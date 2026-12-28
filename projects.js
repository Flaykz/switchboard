// projects.js — Projects: a piece of work with a folder on disk.
//
// A project owns a root folder under the projects root (default ~/Switchboard),
// attaches zero or more folders (the cwds sessions run in), and files sessions
// under itself or under one of its tracks. The folder on disk carries the
// context: CLAUDE.md / AGENTS.md is the brief every session below it reads,
// plan.md holds the plan in whatever form the agent writes it, plan-tracker.md
// is the fixed-format checklist Switchboard reads for progress, and todos.md
// the follow-ups.
//
// Rows live in their own tables (db.js: projects, project_folders, tracks) and
// the session ↔ project link is session_meta.projectId / trackId. Nothing here
// is keyed on the `project:<path>` settings blob, which is deleted when a folder
// is hidden.
//
// Like session-cache.js this is a singleton initialised with init(ctx) so tests
// can hand it a fake db and a fake session list.

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const git = require('./git');
const gitGraphService = require('./git-graph-service');
const planParser = require('./public/plan-parser');
const { NOTE_FILES, noteDir } = require('./public/notes-path');
const projectNotes = require('./project-notes');
const projectInstructions = require('./project-instructions');
const projectReference = require('./project-reference');
const { readPreviewFile } = require('./project-files');
const sessionConfig = require('./public/session-config');
const {
  createResolver, createWorkdirMatcher, fileSessions, directoryMatch, otherCheckoutTest, realOrResolved, isInside,
} = require('./project-membership');

const DEFAULT_ROOT_NAME = 'Switchboard';
const REPOS_DIR = 'repos';
const ADDED_FILES_DIR = 'added-files';
const BRANCH_NAME_RE = /^(?!-)[A-Za-z0-9._\/-]+$/;
const SLUG_MAX = 60;
const FOLDER_MODES = new Set(['in-place', 'worktree']);
const PROJECT_STATUSES = new Set(['active', 'done']);
// A .env is a few lines; anything larger under that name is something else.
const ENV_FILE_MAX_BYTES = 1024 * 1024;
const ENV_SKIP_DIRS = new Set(['.git', 'node_modules', 'vendor', '.venv', 'venv']);
// How often the notes kept in a repository are checked for changes.
const NOTE_POLL_MS = 1000;

const scheduleTime = require('./public/schedule-time');

let db, log, buildProjectsFromCache, notifyRendererProjectsChanged, isHarnessId, plansDir, notePollMs;

function init(ctx) {
  db = ctx.db;
  log = ctx.log || console;
  buildProjectsFromCache = ctx.buildProjectsFromCache;
  notifyRendererProjectsChanged = ctx.notifyRendererProjectsChanged || (() => {});
  // Which CLI ids a track may name. Main passes the harness registry; tests
  // and callers that do not care accept anything.
  isHarnessId = ctx.isHarnessId || (() => true);
  // Where Claude Code keeps plan-mode plans (~/.claude/plans), for adopting one.
  plansDir = ctx.plansDir || path.join(os.homedir(), '.claude', 'plans');
  // Tests shorten it.
  notePollMs = ctx.notePollMs || NOTE_POLL_MS;
  // Project templates; tests point this at a temp folder or the bundled one.
  templatesDir = ctx.templatesDir || null;
}

// --- Root and slugs ---

function expandHome(p) {
  if (p === '~') return os.homedir();
  if (p.startsWith('~' + path.sep) || p.startsWith('~/')) return path.join(os.homedir(), p.slice(2));
  return p;
}

/** Where new projects are created. A global-only setting, like hiddenProjects. */
function projectsRoot() {
  const global = (db.getSetting && db.getSetting('global')) || {};
  const configured = typeof global.projectsRoot === 'string' ? global.projectsRoot.trim() : '';
  return configured ? path.resolve(expandHome(configured)) : path.join(os.homedir(), DEFAULT_ROOT_NAME);
}

/** Lowercase, runs of non [a-z0-9] become "-", trimmed, at most SLUG_MAX chars. */
function slugify(name) {
  let slug = String(name || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  if (slug.length > SLUG_MAX) slug = slug.slice(0, SLUG_MAX).replace(/-+$/g, '');
  return slug;
}

/** slugify(name), with -2, -3, … appended while a project already uses it. */
function uniqueSlug(name) {
  const base = slugify(name) || 'project';
  if (!db.getProjectBySlug(base)) return base;
  for (let n = 2; ; n++) {
    const candidate = `${base}-${n}`;
    if (!db.getProjectBySlug(candidate)) return candidate;
  }
}

// --- Files written into a new project folder ---
//
// The brief uses absolute paths throughout, because a session may start in an
// attached folder rather than the project folder and "./plan.md" would then
// point at the wrong place.
//
// Everything Switchboard owns — the title, the project folder, the working
// rules and the attached-folder list — sits in one block between markers. It
// is rewritten whole on every sync, so a change to any of it reaches projects
// that already exist. Anything outside the markers is the user's and is never
// touched.

const MANAGED_START = '<!-- switchboard:managed -->';
const MANAGED_END = '<!-- /switchboard:managed -->';
const MANAGED_NOTE = '<!-- Managed by Switchboard: this block is replaced on update. Put your own notes outside it. -->';
const BRIEF_FILES = ['CLAUDE.md', 'AGENTS.md'];

function foldersSection(folderPaths, notesDir, workdir = null) {
  const lines = ['## Attached folders'];
  if (workdir) {
    lines.unshift('## Working directory',
      `${workdir} is where the work of this project happens. Unless the user specifies otherwise, interpret their requests in the context of this directory. The first time you work in it in a session, read its own instructions (CLAUDE.md or AGENTS.md at its root) and follow them there.`,
      '');
  }
  if (!folderPaths.length) {
    lines.push(workdir ? 'No other folders are attached.' : 'No folders are attached yet. Attach the repos this project works in from the project settings in Switchboard.');
  } else {
    const holds = notesDir ? 'notes, drafts' : 'plans, notes, drafts';
    const holder = workdir ? 'notes folder' : 'project folder';
    lines.push(`These attached folders are part of the project's working context. Unless the user specifies otherwise, interpret their requests—including questions, explanations, investigations, reviews, planning, and changes—in the context of these folders. Inspect the relevant attached folders to understand the request and ground your response in their contents. The ${holder} holds shared ${holds}, and context; it is not the full scope of the work. The first time you work in an attached folder in a session, read its own instructions (CLAUDE.md or AGENTS.md at its root) and follow them there. Once read, they hold for the rest of the session; do not re-read them before each task.`);
    for (const p of folderPaths) lines.push(`- ${p}`);
  }
  if (workdir || folderPaths.length) {
    lines.push('', 'If this session started in a git worktree of a directory named above, work in that worktree instead; only the notes are read and written at the paths given here.');
  }
  return lines.join('\n') + '\n';
}

// The plan itself is the agent's to shape (plan.md). What Switchboard reads is
// the tracker (plan-tracker.md), whose format is fixed so progress can be
// parsed. Neither is read at the start of a session; the rules say to open
// them only when the user brings the plan or the todos up. None of these
// files is created up front: the agent makes them when it first needs them.
const PROJECT_FILES = NOTE_FILES;
// The files that make up a project's notes: memory.md never leaves the root.
const PLAN_FILES = NOTE_FILES.filter(name => name !== 'memory.md');

/** The one place main resolves a note file (plan, tracker, todos, memory). */
function notesPath(project, name) {
  return path.join(noteDir(project, name) || project.root, name);
}

/** The one block Switchboard owns: title, folder, rules, attached folders. */
function managedBlock(name, root, folderPaths = [], notesDir = null, workdir = null) {
  const others = workdir ? folderPaths.filter(p => !projectNotes.samePath(p, workdir)) : folderPaths;
  const where = workdir ? `Working directory: ${workdir}\nNotes folder: ${root}` : `Project folder: ${root}`;
  return `${MANAGED_START}
${MANAGED_NOTE}
# ${name}
${where}

${projectInstructions.briefRules({ root, notesDir, workdir })}
${foldersSection(others, notesDir, workdir)}${MANAGED_END}
`;
}

/**
 * A new brief: the managed block, then whatever the template adds below it as
 * the user's own text. Without a template the managed block is the whole file.
 */
function defaultBrief(name, root, folderPaths = [], header = null, notesDir = null, workdir = null) {
  const block = managedBlock(name, root, folderPaths, notesDir, workdir);
  return header ? `${block}\n${header}` : block;
}

function writeIfMissing(filePath, content) {
  if (fs.existsSync(filePath)) return false;
  fs.writeFileSync(filePath, content, 'utf8');
  return true;
}

/** Only the brief is written up front; plan, tracker, todos and memory are the agent's to create. */
function writeProjectFiles(root, name, folderPaths, header = null, notesDir = null, workdir = null) {
  const brief = defaultBrief(name, root, folderPaths, header, notesDir, workdir);
  for (const file of BRIEF_FILES) writeIfMissing(path.join(root, file), brief);
}

// --- Templates ---
//
// A template is a folder under <data dir>/templates/<kind>/ with a
// template.json ({ name, description, tracks }) and the files a new project
// starts with. Three are seeded from the app's own templates/ folder the
// first time the folder is missing; after that they are the user's to edit,
// and a new folder there is a new template with no code change. A template's
// CLAUDE.md is the top of the brief; the working rules and the folder block
// are still appended, so every project keeps the same contract.

const BUNDLED_TEMPLATES_DIR = path.join(__dirname, 'templates');
const TEMPLATE_META = 'template.json';
const TEMPLATE_KIND_RE = /^[a-z0-9][a-z0-9-]*$/;
let templatesDir = null;

function dataDir() {
  return process.env.SWITCHBOARD_DATA_DIR ? path.resolve(process.env.SWITCHBOARD_DATA_DIR) : path.join(os.homedir(), '.switchboard');
}

function templatesRoot() {
  return templatesDir || path.join(dataDir(), 'templates');
}

/** Copy the bundled templates in when the folder does not exist yet. Never overwrites. */
function seedTemplates() {
  const dir = templatesRoot();
  if (fs.existsSync(dir)) return false;
  if (!fs.existsSync(BUNDLED_TEMPLATES_DIR)) return false;
  try {
    fs.cpSync(BUNDLED_TEMPLATES_DIR, dir, { recursive: true });
    return true;
  } catch (err) {
    log.error?.(`[projects] could not seed templates into ${dir}`, err);
    return false;
  }
}

function readTemplate(kind) {
  if (typeof kind !== 'string' || !TEMPLATE_KIND_RE.test(kind)) return null;
  const dir = path.join(templatesRoot(), kind);
  const metaPath = path.join(dir, TEMPLATE_META);
  if (!fs.existsSync(metaPath)) return null;
  let meta;
  try { meta = JSON.parse(fs.readFileSync(metaPath, 'utf8')); } catch { return null; }
  const tracks = (Array.isArray(meta.tracks) ? meta.tracks : [])
    .map(t => (typeof t === 'string' ? { name: t } : t))
    .filter(t => t && typeof t.name === 'string' && t.name.trim())
    .map(t => ({ name: t.name.trim(), cli: typeof t.cli === 'string' && t.cli ? t.cli : null }));
  return { kind, dir, name: typeof meta.name === 'string' && meta.name.trim() ? meta.name.trim() : kind, description: typeof meta.description === 'string' ? meta.description : '', tracks };
}

function listTemplates() {
  seedTemplates();
  const dir = templatesRoot();
  const templates = [];
  if (fs.existsSync(dir)) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const template = readTemplate(entry.name);
      if (template) templates.push({ kind: template.kind, name: template.name, description: template.description, tracks: template.tracks });
    }
  }
  templates.sort((a, b) => a.name.localeCompare(b.name));
  return { dir, templates };
}

function renderTemplateText(text, vars) {
  return String(text).replace(/\{\{\s*(name|slug|root)\s*\}\}/g, (_m, key) => vars[key] ?? '');
}

/**
 * Copy a template's files into a new project folder. Markdown files have
 * {{name}}, {{slug}} and {{root}} filled in; template.json and the brief
 * files are skipped (the brief is composed separately). Returns the brief
 * header from the template's CLAUDE.md, or null.
 */
function applyTemplate(template, root, vars) {
  let header = null;
  const walk = (from, rel) => {
    for (const entry of fs.readdirSync(from, { withFileTypes: true })) {
      const childRel = rel ? path.join(rel, entry.name) : entry.name;
      const source = path.join(from, entry.name);
      if (entry.isDirectory()) {
        fs.mkdirSync(path.join(root, childRel), { recursive: true });
        walk(source, childRel);
        continue;
      }
      if (!entry.isFile()) continue;
      if (!rel && entry.name === TEMPLATE_META) continue;
      if (!rel && BRIEF_FILES.includes(entry.name)) {
        if (entry.name === 'CLAUDE.md' || (entry.name === 'AGENTS.md' && !header)) {
          header = renderTemplateText(fs.readFileSync(source, 'utf8'), vars).trimEnd() + '\n';
        }
        continue;
      }
      const dest = path.join(root, childRel);
      if (fs.existsSync(dest)) continue;
      if (/\.md$/i.test(entry.name)) fs.writeFileSync(dest, renderTemplateText(fs.readFileSync(source, 'utf8'), vars), 'utf8');
      else fs.copyFileSync(source, dest);
    }
  };
  walk(template.dir, '');
  return header;
}

/**
 * Create one of the agent-owned files when the user opens it from the page
 * before any session has. Only the four known names, only when missing.
 */
function createProjectFile(projectId, name, content) {
  const project = db.getProject(projectId);
  if (!project) return { error: 'Project not found' };
  if (!PROJECT_FILES.includes(name)) return { error: `Not a project file: ${name}` };
  const note = prepareNoteWrite(project, name);
  if (note.error) return { error: note.error };
  const { filePath } = note;
  if (fs.existsSync(filePath)) return { ok: true, filePath, created: false };
  const label = name.replace(/\.md$/, '').replace(/-/g, ' ');
  const text = typeof content === 'string' ? content : `# ${project.name} ${label}\n\n`;
  // 'wx': a file that appeared since the check (a checkout, a session) is kept.
  try { fs.writeFileSync(filePath, text, { encoding: 'utf8', flag: 'wx' }); } catch (err) {
    if (err.code === 'EEXIST') return { ok: true, filePath, created: false };
    return { error: err.message };
  }
  return { ok: true, filePath, created: true };
}

// --- Note access ---
// A note may live in an attached repository (notesDir), outside the project
// folder. These are the only paths that reach it, by project and file name, so
// the page never names a path and project-file access stays confined to root.

function resolveNote(project, name) {
  return projectNotes.resolveNote(project, db.listProjectFolders(project.id), name);
}

function prepareNoteWrite(project, name) {
  return projectNotes.prepareNoteWrite(project, db.listProjectFolders(project.id), name);
}

/** A note's text, or null when it does not exist or cannot be reached. */
function readNoteText(project, name) {
  const note = resolveNote(project, name);
  if (note.error) return null;
  try { return fs.readFileSync(note.filePath, 'utf8'); } catch { return null; }
}

/** One note for the page's editor and cards. */
function readNote(projectId, name) {
  const project = db.getProject(projectId);
  if (!project) return { ok: false, error: 'Project not found' };
  if (!PROJECT_FILES.includes(name)) return { ok: false, error: `Not a project file: ${name}` };
  const note = resolveNote(project, name);
  if (note.error) return { ok: false, error: note.error, code: 'NOTES_UNAVAILABLE' };
  try { return { ok: true, ...readPreviewFile(note.filePath) }; } catch (err) {
    return { ok: false, error: err.message, code: err.code };
  }
}

/**
 * Save the editor's text to a note. A note outside the project folder changes
 * under us (checkout, pull, session), so it is only written while the disk still
 * holds `loaded`, the text the editor started from (null: no file). Otherwise
 * nothing is written and the answer is NOTE_CONFLICT with the text on disk, to
 * send back as `loaded` once the user agreed to overwrite it.
 */
function saveNote(projectId, name, content, loaded) {
  const project = db.getProject(projectId);
  if (!project) return { ok: false, error: 'Project not found' };
  if (!PROJECT_FILES.includes(name)) return { ok: false, error: `Not a project file: ${name}` };
  if (typeof content !== 'string') return { ok: false, error: 'A note must be text' };
  const note = resolveNote(project, name);
  if (note.error) return { ok: false, error: note.error };
  if (note.dir) return saveSharedNote(project, name, note.filePath, content, loaded);
  if (!fs.existsSync(note.filePath)) return { ok: false, error: 'File does not exist' };
  try { fs.writeFileSync(note.filePath, content, 'utf8'); } catch (err) { return { ok: false, error: err.message }; }
  return { ok: true };
}

function saveSharedNote(project, name, filePath, content, loaded) {
  // The editor only speaks LF: line endings alone are not a change.
  const lf = (text) => text.replace(/\r\n/g, '\n');
  let disk = null;
  try { disk = fs.readFileSync(filePath, 'utf8'); } catch (err) {
    if (err.code !== 'ENOENT') return { ok: false, error: err.message };
  }
  const conflict = () => ({
    ok: false, code: 'NOTE_CONFLICT', disk,
    error: disk === null ? `${name} no longer exists on disk.` : `${name} changed on disk since it was opened.`,
  });
  const expected = disk === null
    ? loaded === null
    : lf(disk) === lf(content) || (typeof loaded === 'string' && lf(disk) === lf(loaded));
  if (!expected) return conflict();
  if (disk === null) {
    const prepared = prepareNoteWrite(project, name);
    if (prepared.error) return { ok: false, error: prepared.error };
  }
  try { fs.writeFileSync(filePath, content, { encoding: 'utf8', flag: disk === null ? 'wx' : 'w' }); } catch (err) {
    if (err.code !== 'EEXIST') return { ok: false, error: err.message };
    disk = readTextOrEmpty(filePath);
    return conflict();
  }
  return { ok: true };
}

// --- Agent instructions ---
// instructions.md and the reference line live in the repository: they are only
// written here on the user's action, never by a brief sync.

function withNotesProject(projectId, run) {
  const project = db.getProject(projectId);
  if (!project) return { ok: false, error: 'Project not found' };
  return run(project, db.listProjectFolders(projectId));
}

/** The state of instructions.md and of the reference line, with their previews. */
function agentInstructions(projectId) {
  return withNotesProject(projectId, (project, folders) => ({
    ok: true,
    instructions: projectInstructions.instructionsStatus(project, folders),
    reference: projectReference.referencePreview(project, folders),
  }));
}

function writeAgentInstructions(projectId, seen) {
  return withNotesProject(projectId, (project, folders) => projectInstructions.writeInstructions(project, folders, seen));
}

function addInstructionsReference(projectId, shown) {
  return withNotesProject(projectId, (project, folders) => projectReference.addReference(project, folders, shown));
}

/** Files the user has dropped into this project's durable context folder. */
function addedFilesAtRoot(root) {
  const dirPath = path.join(root, ADDED_FILES_DIR);
  let entries;
  try {
    if (!fs.lstatSync(dirPath).isDirectory()) return { dirPath, files: [] };
    entries = fs.readdirSync(dirPath, { withFileTypes: true });
  } catch { entries = []; }
  const files = [];
  for (const entry of entries) {
    if (!entry.isFile()) continue;
    const filePath = path.join(dirPath, entry.name);
    let stat;
    try { stat = fs.lstatSync(filePath); } catch { continue; }
    files.push({
      name: entry.name,
      relativePath: path.join(ADDED_FILES_DIR, entry.name),
      type: 'file',
      size: stat.size,
      modified: stat.mtime.toISOString(),
    });
  }
  files.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }));
  return { dirPath, files };
}

// Bounds for the Overview's Recent Files walk, so a project folder that
// collects something huge cannot stall the page.
const RECENT_FILES_MAX_DEPTH = 6;
const RECENT_FILES_MAX_ENTRIES = 5000;

/**
 * The newest files in the project folder, by when each was created, so a plan
 * edited every hour does not crowd out a file added today. Skips the briefs
 * every project starts with, attached repositories under repos/, hidden
 * entries and dependency folders. Symlinks are not followed.
 */
function listRecentProjectFiles(projectId, limit = 5) {
  const project = db.getProject(projectId);
  if (!project) return { error: 'Project not found' };
  const count = Math.max(1, Math.min(50, Number(limit) || 5));
  const root = project.root;
  const found = [];
  let visited = 0;
  const walk = (rel, depth) => {
    let entries;
    try { entries = fs.readdirSync(path.join(root, rel), { withFileTypes: true }); } catch { return; }
    for (const entry of entries) {
      if (++visited > RECENT_FILES_MAX_ENTRIES) return;
      if (entry.name.startsWith('.')) continue;
      const childRel = rel ? path.join(rel, entry.name) : entry.name;
      if (entry.isDirectory()) {
        if ((!rel && entry.name === REPOS_DIR) || ENV_SKIP_DIRS.has(entry.name) || depth >= RECENT_FILES_MAX_DEPTH) continue;
        walk(childRel, depth + 1);
      } else if (entry.isFile() && !(!rel && BRIEF_FILES.includes(entry.name))) {
        let stat;
        try { stat = fs.lstatSync(path.join(root, childRel)); } catch { continue; }
        // Filesystems that do not record creation time report 0; use mtime there.
        const addedMs = stat.birthtimeMs > 0 ? stat.birthtimeMs : stat.mtimeMs;
        found.push({ name: entry.name, relativePath: childRel, added: new Date(addedMs).toISOString(), size: stat.size, addedMs });
      }
    }
  };
  walk('', 0);
  found.sort((a, b) => b.addedMs - a.addedMs || a.relativePath.localeCompare(b.relativePath));
  return { ok: true, files: found.slice(0, count).map(({ addedMs, ...file }) => file) };
}

function listAddedFiles(projectId) {
  const project = db.getProject(projectId);
  if (!project) return { error: 'Project not found' };
  return { ok: true, ...addedFilesAtRoot(project.root) };
}

/** Pick a non-destructive destination such as "brief (2).pdf" on collisions. */
function uniqueAddedFilePath(dirPath, name) {
  const first = path.join(dirPath, name);
  if (!fs.existsSync(first)) return first;
  const ext = path.extname(name);
  const stem = name.slice(0, name.length - ext.length);
  for (let n = 2; ; n++) {
    const candidate = path.join(dirPath, `${stem} (${n})${ext}`);
    if (!fs.existsSync(candidate)) return candidate;
  }
}

/**
 * Copy dropped files into <project>/added-files without overwriting anything.
 * Source paths come from Electron's webUtils.getPathForFile; main still
 * validates every one before touching the project folder.
 */
async function addProjectFiles(projectId, sourcePaths) {
  const project = db.getProject(projectId);
  if (!project) return { error: 'Project not found' };
  if (!Array.isArray(sourcePaths) || !sourcePaths.length) return { error: 'No files were dropped' };

  const dirPath = path.join(project.root, ADDED_FILES_DIR);
  const added = [];
  const errors = [];
  const seen = new Set();
  for (const raw of sourcePaths) {
    const source = typeof raw === 'string' && path.isAbsolute(raw) ? path.resolve(raw) : '';
    if (!source) {
      errors.push(`${path.basename(String(raw || 'File')) || 'File'}: Source path must be absolute`);
      continue;
    }
    if (seen.has(source)) continue;
    seen.add(source);
    const label = path.basename(source) || String(raw || 'File');
    try {
      const stat = await fs.promises.lstat(source);
      if (!stat.isFile()) throw new Error('Only files can be added');
      await fs.promises.mkdir(dirPath, { recursive: true });
      const dirStat = await fs.promises.lstat(dirPath);
      if (!dirStat.isDirectory()) throw new Error(`${ADDED_FILES_DIR} must be a regular folder`);
      const [rootReal, dirReal] = await Promise.all([
        fs.promises.realpath(project.root),
        fs.promises.realpath(dirPath),
      ]);
      if (path.dirname(dirReal) !== rootReal) throw new Error(`${ADDED_FILES_DIR} must be inside the project folder`);
      const destination = uniqueAddedFilePath(dirPath, label);
      await fs.promises.copyFile(source, destination, fs.constants.COPYFILE_EXCL);
      added.push(path.basename(destination));
    } catch (err) {
      errors.push(`${label}: ${err.message}`);
    }
  }
  if (added.length) notifyRendererProjectsChanged();
  return { ok: true, ...addedFilesAtRoot(project.root), added, errors };
}

/**
 * Replace the managed block in one brief file. When the markers are missing —
 * the user deleted them — the block goes back at the top, where a new brief
 * puts it, and the user's own text stays below.
 */
function syncBriefFile(filePath, block) {
  if (!fs.existsSync(filePath)) return false;
  const text = fs.readFileSync(filePath, 'utf8');
  // Remove every complete block, not just the first. Do not let an unclosed
  // legacy header consume a later block (or the user's notes between them).
  let inserted = false;
  const replacement = () => {
    if (inserted) return '';
    inserted = true;
    return block.trimEnd() + '\n';
  };
  let next = text.replace(/<!-- switchboard:managed -->(?:(?!<!-- switchboard:managed -->)[\s\S])*?<!-- \/switchboard:managed -->\r?\n?/g, replacement);
  // Older briefs left the outer managed marker open and owned only this
  // header plus individually delimited rules/folders sections. Keep any text
  // outside those sections, including notes after the final folders marker.
  next = next.replace(/<!-- switchboard:managed -->\r?\n<!-- Managed by Switchboard: this block is replaced on update\. Put your own notes outside it\. -->\r?\n# [^\r\n]*\r?\nProject folder: [^\r\n]*\r?\n\s*(?=<!-- switchboard:rules -->)/g, replacement);
  next = next.replace(/<!-- switchboard:(rules|folders) -->[\s\S]*?<!-- \/switchboard:\1 -->\r?\n?/g, '');
  if (!inserted) next = block.trimEnd() + '\n\n' + next.trimStart();
  if (next !== text) fs.writeFileSync(filePath, next, 'utf8');
  return true;
}

/**
 * Keep the managed block in CLAUDE.md and AGENTS.md current — the title, the
 * project folder, the working rules and the attached-folder list. Generated
 * instructions belong only in the project root, never in attached repos.
 */
async function syncProjectBrief(projectId) {
  const project = db.getProject(projectId);
  if (!project) return [];
  const folders = db.listProjectFolders(projectId);
  const block = managedBlock(project.name, project.root, folders.map(f => f.path), project.notesDir, workingDirectory(project, folders));
  const failed = [];
  for (const file of BRIEF_FILES) {
    try { syncBriefFile(path.join(project.root, file), block); } catch (err) {
      log.error?.(`[projects] could not update ${file} in ${project.root}`, err);
      failed.push(file);
    }
  }
  return failed;
}

/**
 * Bring every project's brief up to date at startup, so a Switchboard upgrade
 * that changes the working rules reaches projects that already exist. Each
 * file is only written when its text actually changed, so this is normally a
 * no-op.
 */
async function syncAllProjectBriefs() {
  let projectList = [];
  try { projectList = db.listProjects() || []; } catch (err) {
    log.error?.('[projects] could not list projects to sync briefs', err);
    return;
  }
  for (const project of projectList) {
    try { await syncProjectBrief(project.id); } catch (err) {
      log.error?.(`[projects] could not sync the brief for ${project.name}`, err);
    }
  }
}

/**
 * Save the brief from the project page. CLAUDE.md and AGENTS.md always carry
 * the same text in the project root. The managed folder block is re-synced, which
 * puts it back if the user deleted it. Returns the text as written.
 */
async function saveBrief(projectId, content) {
  const project = db.getProject(projectId);
  if (!project) return { error: 'Project not found' };
  if (typeof content !== 'string') return { error: 'Brief must be text' };
  const text = content.endsWith('\n') || content === '' ? content : content + '\n';
  try {
    for (const file of BRIEF_FILES) fs.writeFileSync(path.join(project.root, file), text, 'utf8');
  } catch (err) {
    return { error: `Could not write the brief: ${err.message}` };
  }
  await syncProjectBrief(projectId);
  const saved = fs.readFileSync(path.join(project.root, 'CLAUDE.md'), 'utf8');
  return { ok: true, content: saved };
}

// --- Working directory ---
// The project's defaultCwd, when it is in an attached folder: the base the work
// happens in, the project folder holding the notes.

/** Whether cwd is one of these folders or inside one. */
function inFolders(cwd, folders) {
  const real = realOrResolved(cwd);
  return folders.some(f => isInside(real, realOrResolved(f.path)));
}

function workingDirectory(project, folders) {
  return project.defaultCwd && inFolders(project.defaultCwd, folders) ? project.defaultCwd : null;
}

/**
 * Why a folder cannot leave the project, or null: it holds the working
 * directory and no other attached folder does. removesCheckout: the files are
 * being deleted, so another folder covering them does not help.
 */
function workdirDetachError(projectId, folderPath, { removesCheckout = false, alsoLeaving = [] } = {}) {
  const cwd = db.getProject(projectId)?.defaultCwd;
  if (!cwd || !inFolders(cwd, [{ path: folderPath }])) return null;
  const rest = db.listProjectFolders(projectId).filter(f => f.path !== folderPath && !alsoLeaving.includes(f.path));
  if (!removesCheckout && inFolders(cwd, rest)) return null;
  return `${folderPath} holds the working directory of this project, so it cannot be detached or removed. Choose another working directory, or the project folder, first.`;
}

/** Why one of these folders could not be detached if all of them went, or null. */
function detachRefusal(projectId, folderPaths) {
  for (const folderPath of folderPaths) {
    const notesError = notesDetachError(projectId, folderPath);
    if (notesError) return { error: notesError };
    const error = workdirDetachError(projectId, folderPath, { alsoLeaving: folderPaths });
    if (error) return { error, code: 'WORKDIR' };
  }
  return null;
}

/**
 * Record what the working directory rule says now. Called before anything that
 * changes the rule, so those sessions stay where they are, and after it when
 * the change can free sessions for a project.
 */
function recordWorkdirSessions() {
  return fileSessions(db);
}

/**
 * Filing follows the cache write and can fail on its own, so the whole cache is
 * offered once more after the initial indexing.
 */
function catchUpWorkdirSessions() {
  try {
    if (recordWorkdirSessions()) notifyRendererProjectsChanged();
  } catch (err) {
    log.error('[projects] could not file cached sessions', err?.message || String(err));
  }
}

/** Every session the Sessions tab can show, archived included, raw terminals not. */
function cachedSessions() {
  return (buildProjectsFromCache(true) || []).flatMap(folder => folder.sessions || [])
    .filter(session => session.type !== 'terminal');
}

// --- Validation helpers ---

function isDirectory(p) {
  try { return fs.statSync(p).isDirectory(); } catch { return false; }
}

function normalizeFolderSpec(spec) {
  if (!spec || typeof spec !== 'object') return { error: 'Folder must be an object' };
  const folderPath = typeof spec.path === 'string' ? spec.path.trim() : '';
  if (!folderPath || !path.isAbsolute(folderPath)) return { error: 'Folder path must be absolute' };
  if (!isDirectory(folderPath)) return { error: `Not a directory: ${folderPath}` };
  const mode = spec.mode || 'in-place';
  if (!FOLDER_MODES.has(mode)) return { error: `Unknown folder mode: ${mode}` };
  // Only a worktree needs .env copied; an in-place folder already has its own.
  const copyEnv = mode === 'worktree' && Array.isArray(spec.copyEnv)
    ? spec.copyEnv.filter(name => typeof name === 'string')
    : [];
  return { path: path.resolve(folderPath), mode, branch: typeof spec.branch === 'string' ? spec.branch.trim() : '', copyEnv };
}

// --- Tree node shape handed to the renderer ---

function trackNode(row) {
  return {
    id: row.id, projectId: row.projectId, name: row.name,
    cwd: row.cwd || null, cli: row.cli || null, status: row.status || 'active',
    sortOrder: row.sortOrder || 0, created: row.created,
    sessions: [],
  };
}

/** A schedule row as the renderer sees it: booleans, nulls, and nothing it cannot use. */
function scheduleNode(row) {
  return {
    id: row.id, name: row.name,
    projectId: row.projectId || null, trackId: row.trackId || null, cwd: row.cwd || null,
    prompt: row.prompt,
    every: row.every, atHour: row.atHour ?? null, atMinute: row.atMinute ?? null,
    weekday: row.weekday ?? null, cron: row.cron || null,
    cli: row.cli || null, enabled: !!row.enabled, catchUp: !!row.catchUp,
    sessionConfig: row.sessionConfig || {},
    sourceFile: row.sourceFile || null,
    lastRunAt: row.lastRunAt || null, lastSessionId: row.lastSessionId || null,
    created: row.created,
  };
}

function projectNode(row, folderRows = [], trackRows = [], scheduleRows = []) {
  const added = addedFilesAtRoot(row.root);
  return {
    id: row.id, name: row.name, slug: row.slug, root: row.root,
    status: row.status || 'active',
    sharedBranch: row.sharedBranch === undefined ? true : !!row.sharedBranch,
    branchName: row.branchName || null,
    defaultCwd: row.defaultCwd || null,
    workdirSince: row.workdirSince || null,
    notesDir: row.notesDir || null,
    notesError: projectNotes.notesError(row, folderRows),
    // Only a folder that is gone can be replaced by the one it moved to.
    notesCarrierMissing: !!row.notesDir && isMissing(projectNotes.notesCarrier(row.notesDir)),
    snoozedUntil: row.snoozedUntil || null,
    snoozedAt: row.snoozedAt || null,
    created: row.created, modified: row.modified,
    lastActivity: null, sessionCount: 0,
    addedFilesPath: added.dirPath,
    addedFiles: added.files,
    folders: folderRows.map(f => ({
      path: f.path, mode: f.mode || 'in-place', sourcePath: f.sourcePath || null,
      branch: f.branch || null, sortOrder: f.sortOrder || 0,
    })),
    tracks: trackRows.map(trackNode),
    schedules: scheduleRows.map(scheduleNode),
    sessions: [],
  };
}

function loadProjectNode(id) {
  const row = db.getProject(id);
  if (!row) return null;
  return projectNode(row, db.listProjectFolders(id), db.listTracks(id), db.listSchedulesByProject(id));
}

// --- Create / update / delete ---

/**
 * The notesDir of a new project that keeps its plan and todos in one of its
 * folders. Computed here: the page only says which folder.
 */
async function notesDirForNewProject(value, folders) {
  if (typeof value !== 'string' || !path.isAbsolute(value)) return { error: 'Notes folder must be an absolute path' };
  const folder = folders.find(f => projectNotes.samePath(f.path, value));
  if (!folder) return { error: 'Notes folder must be one of the attached folders' };
  // A new worktree does not exist yet, so it cannot be checked before writing.
  if (folder.mode !== 'in-place') return { error: 'Notes can only be kept in a folder attached in place, not on a new worktree' };
  const refused = await notesCarrierError(folder.path);
  if (refused) return { error: refused };
  return { notesDir: projectNotes.notesDirIn(folder.path) };
}

/** Why a folder cannot carry the notes, or null. */
async function notesCarrierError(folderPath) {
  try { await git.repoRoot(folderPath); } catch {
    return `Notes folder is not inside a git repository: ${folderPath}`;
  }
  return unusableCarrier(folderPath);
}

/** The part of notesCarrierError that can be checked again without waiting. */
function unusableCarrier(folderPath) {
  const reason = projectNotes.notesDirError(folderPath);
  return reason ? `Cannot keep notes in ${folderPath}: ${reason}` : null;
}

// --- Changing where the notes are kept ---
// Nothing is copied or moved on disk: only the project points elsewhere.

/** The attached folder a path names, whatever its spelling. */
function attachedFolder(folders, folderPath) {
  return folders.find(f => projectNotes.samePath(f.path, folderPath))
    || folders.find(f => realOrResolved(f.path) === realOrResolved(folderPath))
    || null;
}

const WORKTREE_REFUSAL = 'Notes can only be kept in a folder attached in place, not on a worktree';

/**
 * True when carrier is, or is inside, a worktree folder of the project:
 * removing that checkout would delete the notes with it.
 */
function inWorktree(folders, carrier) {
  const held = realOrResolved(carrier);
  return folders.some(f => f.mode === 'worktree' && projectNotes.within(realOrResolved(f.path), held));
}

/** True only when nothing is there: an unreadable folder is not a moved one. */
function isMissing(p) {
  try { fs.statSync(p); return false; } catch (err) {
    return err.code === 'ENOENT' || err.code === 'ENOTDIR';
  }
}

/**
 * What a project would find if its notes were kept in `folder` (null: the
 * project folder). Read only. projectId, when given, is the project that is
 * changing; without it this is the preview of a new project.
 * { ok, notesDir, files: [{ name, state: 'kept'|'created'|'later' }], hasNotes,
 *   reference, usedBy } where reference is referencePreview's answer (null at the
 * root) and usedBy lists the other projects keeping their notes there.
 */
async function notesFolderPreview({ folder, projectId } = {}) {
  const fail = (error, code) => ({ ok: false, error, ...(code ? { code } : {}) });
  if (folder !== null && (typeof folder !== 'string' || !path.isAbsolute(folder))) return fail('Notes folder must be an absolute path');
  if (folder !== null) {
    const refused = await notesCarrierError(path.resolve(folder));
    if (refused) return fail(refused);
  }
  const project = projectId ? db.getProject(projectId) : null;
  if (projectId && !project) return fail('Project not found');

  let carrier = null;
  if (folder !== null) {
    const folders = project ? db.listProjectFolders(projectId) : [];
    const attached = attachedFolder(folders, folder);
    carrier = attached ? attached.path : path.resolve(folder);
    if (inWorktree(folders, carrier)) return fail(WORKTREE_REFUSAL, 'WORKTREE');
  }
  const notesDir = carrier ? projectNotes.notesDirIn(carrier) : null;
  const names = carrier ? [...PLAN_FILES, projectInstructions.INSTRUCTIONS_FILE] : PLAN_FILES;
  const dir = notesDir || project?.root || null;
  const found = dir ? projectNotes.notesFiles(dir, names) : names.map(name => ({ name, exists: false, isFile: false }));
  const files = found.map(f => ({
    name: f.name,
    state: f.exists ? 'kept' : f.name === projectInstructions.INSTRUCTIONS_FILE ? 'created' : 'later',
  }));
  const hasNotes = found.some(f => f.isFile && PLAN_FILES.includes(f.name));
  const reference = carrier
    ? projectReference.referencePreview({ notesDir }, [{ path: carrier }], { instructionsPlanned: true })
    : null;
  return { ok: true, notesDir, files, hasNotes, reference, usedBy: notesDirUsers(notesDir, projectId) };
}

/** The other projects, whatever their status, whose notesDir is this folder. */
function notesDirUsers(notesDir, projectId) {
  if (!notesDir) return [];
  const real = realOrResolved(notesDir);
  return db.listProjects()
    .filter(p => p.id !== projectId && p.notesDir && projectNotes.samePath(realOrResolved(p.notesDir), real))
    .map(p => ({ id: p.id, name: p.name, status: p.status || 'active' }));
}

/**
 * Keep a project's notes in `folder` (null: the project folder). `expected` is
 * the notesDir the user was looking at. replaceMissing: the repository moved, so
 * the new folder takes the place of the old one. allowEmpty: accept a target
 * with no notes yet.
 * { ok, project, warnings, unchanged? } | { ok: false, error, code? } with code
 * CHANGED, NO_NOTES, WORKTREE or OLD_PRESENT.
 */
async function setNotesFolder(projectId, { folder, expected, replaceMissing = false, allowEmpty = false } = {}) {
  const fail = (error, code) => ({ ok: false, error, ...(code ? { code } : {}) });
  if (!db.getProject(projectId)) return fail('Project not found');
  if (folder !== null && (typeof folder !== 'string' || !path.isAbsolute(folder))) return fail('Notes folder must be an absolute path');
  if (expected !== null && typeof expected !== 'string') return fail('The current notes folder is required');
  if (folder !== null) {
    const refused = await notesCarrierError(path.resolve(folder));
    if (refused) return fail(refused);
  }

  // Nothing below waits until the rows are written: what was read before the
  // await above may be stale by now.
  const project = db.getProject(projectId);
  if (!project) return fail('Project not found');
  const folders = db.listProjectFolders(projectId);
  const current = project.notesDir || null;
  let attached = null;
  let carrier = null;
  if (folder !== null) {
    attached = attachedFolder(folders, folder);
    carrier = attached ? attached.path : path.resolve(folder);
    if (inWorktree(folders, carrier)) return fail(WORKTREE_REFUSAL, 'WORKTREE');
    const unusable = unusableCarrier(carrier);
    if (unusable) return fail(unusable);
  }
  const notesDir = carrier ? projectNotes.notesDirIn(carrier) : null;
  const same = (a, b) => (a === null || b === null ? a === b : projectNotes.samePath(a, b));
  // Already there (a repeated click, another window): nothing left to do.
  if (same(current, notesDir) && (!carrier || attached)) {
    return { ok: true, unchanged: true, project: loadProjectNode(projectId), warnings: [] };
  }
  if (!same(current, expected)) return fail('The notes folder of this project changed meanwhile.', 'CHANGED');
  let replaced = null;
  if (replaceMissing) {
    const old = current && projectNotes.notesCarrier(current);
    if (!old || !carrier || !isMissing(old)) return fail('The previous folder is still there, so it is not replaced.', 'OLD_PRESENT');
    replaced = folders.find(f => projectNotes.samePath(f.path, old)) || null;
  }
  const hasNotes = projectNotes.notesFiles(notesDir || project.root, PLAN_FILES).some(f => f.isFile);
  if (!hasNotes && !allowEmpty) return fail('There is no plan or todos there.', 'NO_NOTES');

  if (replaced) {
    moveFolderRows(projectId, replaced.path, carrier);
  } else if (carrier && !attached) {
    const sortOrder = folders.reduce((max, f) => Math.max(max, f.sortOrder || 0), -1) + 1;
    db.upsertProjectFolder({ projectId, path: carrier, mode: 'in-place', sortOrder });
  }
  db.updateProject(projectId, { notesDir, modified: new Date().toISOString() });

  // The change is made: what fails from here on is reported, not undone.
  const warnings = [];
  const attempt = async (label, run) => {
    try { await run(); } catch (err) {
      log.error?.(`[projects] ${label}`, err);
      warnings.push(`${label}: ${err.message}`);
    }
  };
  if (notesDir) {
    await attempt(projectInstructions.INSTRUCTIONS_FILE, () => {
      const written = projectInstructions.createInstructionsIfMissing(db.getProject(projectId), db.listProjectFolders(projectId));
      if (!written.ok) warnings.push(`${projectInstructions.INSTRUCTIONS_FILE}: ${written.error}`);
    });
  }
  await attempt('Project instructions', async () => {
    for (const file of await syncProjectBrief(projectId)) warnings.push(`${file} could not be updated in ${project.root}`);
  });
  await attempt('File watching', () => refreshPlanWatchers());
  await attempt('Refresh', () => {
    notifyRendererProjectsChanged();
    planCtx?.send?.('project-plan-changed', projectId);
  });
  log.info?.(`[projects] notes of "${project.name}" are now in ${notesDir || project.root}`);
  return { ok: true, project: loadProjectNode(projectId), warnings };
}

async function createProject(spec) {
  const name = typeof spec?.name === 'string' ? spec.name.trim() : '';
  if (!name) return { error: 'Project name is required' };

  const folders = [];
  for (const raw of (Array.isArray(spec.folders) ? spec.folders : [])) {
    const normalized = normalizeFolderSpec(raw);
    if (normalized.error) return { error: normalized.error };
    if (folders.some(f => f.path === normalized.path)) continue;
    folders.push(normalized);
  }
  let base = null;
  if (spec.workingDirectory) {
    const wanted = typeof spec.workingDirectory === 'string' ? path.resolve(spec.workingDirectory.trim()) : '';
    base = folders.find(f => f.path === wanted) || null;
    if (!base) return { error: 'The working directory must be one of the project folders' };
  }
  const branchName = typeof spec.branchName === 'string' && spec.branchName.trim() ? spec.branchName.trim() : null;
  if (branchName && !BRANCH_NAME_RE.test(branchName)) return { error: `Invalid branch name: ${branchName}` };
  let template = null;
  if (spec.template) {
    template = readTemplate(spec.template);
    if (!template) return { error: `Unknown template: ${spec.template}` };
  }
  let notesDir = null;
  if (spec.notesFolder) {
    const notes = await notesDirForNewProject(spec.notesFolder, folders);
    if (notes.error) return { error: notes.error };
    notesDir = notes.notesDir;
  }

  const slug = uniqueSlug(name);
  const rootDir = projectsRoot();
  const root = path.join(rootDir, slug);
  if (fs.existsSync(root)) {
    return { error: `A folder named "${slug}" already exists in ${rootDir}` };
  }

  // In-place folders are listed in the brief right away; worktree folders
  // are added after the row exists, since their path is only known once the
  // checkout is made.
  const inPlace = folders.filter(f => f.mode === 'in-place');
  try {
    fs.mkdirSync(root, { recursive: true });
    const header = template ? applyTemplate(template, root, { name, slug, root }) : null;
    const workdir = base?.mode === 'in-place' ? base.path : null;
    writeProjectFiles(root, name, inPlace.map(f => f.path), header, notesDir, workdir);
  } catch (err) {
    return { error: `Could not create ${root}: ${err.message}` };
  }

  const now = new Date().toISOString();
  const row = {
    id: crypto.randomUUID(), name, slug, root,
    status: 'active',
    sharedBranch: spec.sharedBranch === undefined ? true : !!spec.sharedBranch,
    branchName,
    notesDir,
    created: now, modified: now,
  };
  // A second project on a directory makes it ambiguous from now on.
  recordWorkdirSessions();
  db.insertProject(row);
  inPlace.forEach((f, i) => db.upsertProjectFolder({ projectId: row.id, path: f.path, mode: 'in-place', sortOrder: i }));
  const setBase = (cwd) => db.updateProject(row.id, { defaultCwd: cwd, workdirSince: new Date().toISOString() });
  if (base?.mode === 'in-place') setBase(base.path);
  // A template's tracks start in the project folder and inherit the default CLI
  // unless the template names one.
  if (template) {
    template.tracks.forEach((t, i) => db.insertTrack({
      id: crypto.randomUUID(), projectId: row.id, name: t.name, cwd: null,
      cli: t.cli && isHarnessId(t.cli) ? t.cli : null, status: 'active', sortOrder: i, created: now,
    }));
  }

  const errors = []; // worktrees that could not be made
  const notesErrors = [];
  if (notesDir) {
    const written = projectInstructions.createInstructionsIfMissing(row, db.listProjectFolders(row.id));
    if (!written.ok) notesErrors.push(`${projectInstructions.INSTRUCTIONS_FILE}: ${written.error}`);
  }
  for (const f of folders.filter(f => f.mode === 'worktree')) {
    const result = await attachWorktree(db.getProject(row.id), { path: f.path, branch: f.branch, copyEnv: f.copyEnv }, { notify: false });
    if (result.error) errors.push(`${f.path}: ${result.error}`);
    else if (f === base) {
      setBase(result.folder.path);
      await syncProjectBrief(row.id);
    }
  }

  log.info?.(`[projects] created "${name}" at ${root}`);
  refreshPlanWatchers();
  notifyRendererProjectsChanged();
  return { ok: true, project: loadProjectNode(row.id), errors, notesErrors };
}

function updateProject(id, patch) {
  const row = db.getProject(id);
  if (!row) return { error: 'Project not found' };
  const clean = {};
  if (typeof patch?.name === 'string') {
    const name = patch.name.trim();
    if (!name) return { error: 'Project name is required' };
    clean.name = name;
  }
  if (patch?.status !== undefined) {
    if (!PROJECT_STATUSES.has(patch.status)) return { error: `Unknown status: ${patch.status}` };
    clean.status = patch.status;
  }
  if (patch?.sharedBranch !== undefined) clean.sharedBranch = !!patch.sharedBranch;
  if (patch?.branchName !== undefined) {
    clean.branchName = typeof patch.branchName === 'string' && patch.branchName.trim() ? patch.branchName.trim() : null;
  }
  if (patch?.defaultCwd !== undefined) {
    const cwd = normalizeCwdWithinProject(row, patch.defaultCwd);
    if (cwd.error) return { error: cwd.error };
    clean.defaultCwd = cwd.cwd;
  }
  if (patch?.snoozedUntil !== undefined) {
    const snooze = normalizeSnooze(row, patch.snoozedUntil, clean.status || row.status);
    if (snooze.error) return { error: snooze.error };
    Object.assign(clean, snooze);
  } else if (clean.status === 'done' && row.snoozedUntil) {
    // Finishing a project ends its snooze; Done is not a place to wake up into.
    clean.snoozedUntil = null;
    clean.snoozedAt = null;
  }
  if (!Object.keys(clean).length) return { ok: true, project: loadProjectNode(id) };
  clean.modified = new Date().toISOString();
  const cwdChanged = 'defaultCwd' in clean && !(clean.defaultCwd && row.defaultCwd
    ? projectNotes.samePath(clean.defaultCwd, row.defaultCwd)
    : clean.defaultCwd === (row.defaultCwd || null));
  const ruleChanges = cwdChanged || ('status' in clean && clean.status !== row.status);
  if (ruleChanges) recordWorkdirSessions();
  if (cwdChanged) {
    const attached = clean.defaultCwd && inFolders(clean.defaultCwd, db.listProjectFolders(id));
    clean.workdirSince = attached ? clean.modified : null;
  }
  db.updateProject(id, clean);
  if (ruleChanges) recordWorkdirSessions();
  // The brief names the project and its working directory.
  if (clean.name || cwdChanged) syncProjectBrief(id).catch(err => log.error?.('[projects] could not update the brief', err));
  notifyRendererProjectsChanged();
  return { ok: true, project: loadProjectNode(id) };
}

/**
 * A snooze is a wake time in the future, or null to wake now. Snoozing again
 * to the same instant keeps the original snoozedAt, so a repeated click does
 * not churn the row. Only visibility changes: sessions keep running.
 */
function normalizeSnooze(row, value, status) {
  if (value === null || value === '') return { snoozedUntil: null, snoozedAt: null };
  if (typeof value !== 'string') return { error: 'Wake time must be an ISO date' };
  const wake = Date.parse(value);
  if (!Number.isFinite(wake)) return { error: 'Wake time must be an ISO date' };
  if (wake <= Date.now()) return { error: 'Wake time must be in the future' };
  if (status === 'done') return { error: 'A finished project cannot be snoozed' };
  const iso = new Date(wake).toISOString();
  const sameWake = row.snoozedUntil && Date.parse(row.snoozedUntil) === wake && row.snoozedAt;
  return { snoozedUntil: iso, snoozedAt: sameWake ? row.snoozedAt : new Date().toISOString() };
}

/** Rows only. The folder on disk and every session stay. */
function deleteProject(id) {
  const row = db.getProject(id);
  if (!row) return { error: 'Project not found' };
  recordWorkdirSessions();
  db.deleteProject(id);
  recordWorkdirSessions();
  log.info?.(`[projects] removed "${row.name}" (folder kept at ${row.root})`);
  refreshPlanWatchers();
  notifyRendererProjectsChanged();
  return { ok: true, root: row.root };
}

async function attachFolder(id, spec) {
  const row = db.getProject(id);
  if (!row) return { error: 'Project not found' };
  const normalized = normalizeFolderSpec(spec);
  if (normalized.error) return { error: normalized.error };
  if (normalized.mode === 'worktree') return attachWorktree(row, normalized);
  const existing = db.listProjectFolders(id);
  if (existing.some(f => f.path === normalized.path)) return { ok: true, project: loadProjectNode(id) };
  const sortOrder = existing.reduce((max, f) => Math.max(max, f.sortOrder || 0), -1) + 1;
  db.upsertProjectFolder({ projectId: id, path: normalized.path, mode: 'in-place', sortOrder });
  db.updateProject(id, { modified: new Date().toISOString() });
  await syncProjectBrief(id);
  notifyRendererProjectsChanged();
  return { ok: true, project: loadProjectNode(id) };
}

// --- .env files ---
//
// git worktree add checks out tracked files only, so a repository's .env stays
// behind in the source checkout and the new worktree cannot run the app. The
// new project dialog lists what it found and the user picks; nothing is copied
// unless a name was asked for.

/** A sample file is listed but never picked by default: it is usually tracked already. */
function isEnvSample(name) {
  return /^\.env\.(example|sample|template|dist)$/i.test(path.basename(name));
}

/**
 * The .env files recursively within a folder: `.env` and `.env.*`, sorted, files
 * only, as relative paths. Hidden directories, dependency folders and symlinks are skipped.
 * Big files are left out — a .env is a few lines, and anything large
 * under that name is something else.
 */
function listEnvFiles(dir) {
  const root = typeof dir === 'string' ? path.resolve(dir.trim()) : '';
  if (!root || !isDirectory(root)) return [];
  const names = [];
  const pending = [''];
  while (pending.length) {
    const relativeDir = pending.pop();
    let entries;
    try { entries = fs.readdirSync(path.join(root, relativeDir), { withFileTypes: true }); } catch { continue; }
    for (const entry of entries) {
      const relativePath = path.join(relativeDir, entry.name);
      if (entry.isDirectory()) {
        if (!entry.name.startsWith('.') && !ENV_SKIP_DIRS.has(entry.name)) pending.push(relativePath);
        continue;
      }
      // Do not follow symlinks, including links to directories outside the repo.
      if (!entry.isFile()) continue;
      if (entry.name !== '.env' && !entry.name.startsWith('.env.')) continue;
      try { if (fs.statSync(path.join(root, relativePath)).size > ENV_FILE_MAX_BYTES) continue; } catch { continue; }
      names.push(relativePath);
    }
  }
  names.sort();
  return names;
}

/** The names the dialog ticks for the user: everything but the samples. */
function defaultEnvSelection(dir) {
  return listEnvFiles(dir).filter(name => !isEnvSample(name));
}

/**
 * Copy the named .env files from one folder to another. A name the source
 * does not actually have is ignored, so the renderer can never name a path of
 * its own, and an existing destination is never overwritten.
 */
function copyEnvFiles(source, target, names) {
  const wanted = Array.isArray(names) ? names : [];
  if (!wanted.length) return { copied: [], skipped: [] };
  const available = new Set(listEnvFiles(source));
  const copied = [];
  const skipped = [];
  for (const name of wanted) {
    if (!available.has(name)) { skipped.push(name); continue; }
    const dest = path.join(target, name);
    if (fs.existsSync(dest)) { skipped.push(name); continue; }
    try {
      // Create missing parents, but never copy through a destination symlink.
      let parent = target;
      for (const part of name.split(path.sep).slice(0, -1)) {
        parent = path.join(parent, part);
        try { fs.mkdirSync(parent); } catch (err) { if (err.code !== 'EEXIST') throw err; }
        const stat = fs.lstatSync(parent);
        if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error('Unsafe destination directory');
      }
      fs.copyFileSync(path.join(source, name), dest, fs.constants.COPYFILE_EXCL);
      fs.chmodSync(dest, fs.statSync(path.join(source, name)).mode & 0o777);
      copied.push(name);
    } catch (err) {
      log.error?.(`[projects] could not copy ${name} into ${target}`, err);
      skipped.push(name);
    }
  }
  return { copied, skipped };
}

/** The branch a project's worktrees use: one shared name, or per folder. */
function worktreeBranchFor(project, requested) {
  if (project.sharedBranch === undefined || project.sharedBranch) return project.branchName || project.slug;
  return (typeof requested === 'string' && requested.trim()) ? requested.trim() : project.slug;
}

/**
 * Check a repository out under <project>/repos/<name> on the project's branch
 * and attach that checkout. Git creates the branch and worktree registration;
 * Switchboard writes no instruction files or ignore rules in the repository.
 */
async function attachWorktree(project, spec, { notify = true } = {}) {
  const source = typeof spec?.path === 'string' ? path.resolve(spec.path.trim()) : '';
  if (!source || !isDirectory(source)) return { error: `Not a directory: ${source || spec?.path}` };
  let top;
  try { top = await git.repoRoot(source); } catch { return { error: `${source} is not inside a git repository` }; }
  if (realOrResolved(top) !== realOrResolved(source)) {
    return { error: `${source} is not the root of a git repository (${top} is)` };
  }
  const branch = worktreeBranchFor(project, spec.branch);
  if (!BRANCH_NAME_RE.test(branch)) return { error: `Invalid branch name: ${branch}` };

  const existing = db.listProjectFolders(project.id);
  if (existing.some(f => f.sourcePath === source)) return { error: 'That repository is already attached on a branch' };
  const target = path.join(project.root, REPOS_DIR, path.basename(source));
  if (fs.existsSync(target)) return { error: `${target} already exists` };
  if (existing.some(f => f.path === target)) return { error: 'That folder is already attached' };

  try {
    fs.mkdirSync(path.join(project.root, REPOS_DIR), { recursive: true });
    await git.worktreeAdd(source, target, branch);
  } catch (err) {
    return { error: `git worktree add failed: ${err.message}` };
  }

  // The checkout has tracked files only. Bring the .env files the user picked
  // across so a session in the worktree can run the app. Never fatal: the
  // worktree is attached either way.
  const env = copyEnvFiles(source, target, spec.copyEnv);
  if (env.copied.length) log.info?.(`[projects] copied ${env.copied.join(', ')} into ${target}`);

  const sortOrder = existing.reduce((max, f) => Math.max(max, f.sortOrder || 0), -1) + 1;
  db.upsertProjectFolder({ projectId: project.id, path: target, mode: 'worktree', sourcePath: source, branch, sortOrder });
  db.updateProject(project.id, { modified: new Date().toISOString() });
  await syncProjectBrief(project.id);
  log.info?.(`[projects] worktree ${target} on ${branch} from ${source}`);
  if (notify) notifyRendererProjectsChanged();
  return { ok: true, project: loadProjectNode(project.id), folder: { path: target, mode: 'worktree', sourcePath: source, branch }, copiedEnv: env.copied };
}

/**
 * Why a folder cannot leave the project, or null: without the one that holds
 * the notes, the plan would silently start over. removesCheckout: the folder's
 * whole checkout is being deleted, notes folder inside it included.
 */
function notesDetachError(projectId, folderPath, { removesCheckout = false } = {}) {
  const notesDir = db.getProject(projectId)?.notesDir;
  if (!notesDir) return null;
  const carrier = projectNotes.notesCarrier(notesDir);
  // Real paths: through a junction or symlink, two spellings are one checkout.
  const held = realOrResolved(carrier);
  const target = realOrResolved(folderPath);
  const holds = projectNotes.samePath(held, target) || (removesCheckout && projectNotes.within(target, held));
  return holds ? `${carrier} holds this project's plan and todos, so it cannot be detached or removed.` : null;
}

/**
 * Detach a folder. For a worktree folder, removeWorktree also deletes the
 * checkout (never the branch); a dirty checkout is refused with dirty: true
 * unless force is set, so the caller can ask before losing changes.
 */
async function detachFolder(id, folderPath, opts = {}) {
  const row = db.getProject(id);
  if (!row) return { error: 'Project not found' };
  const folder = db.listProjectFolders(id).find(f => f.path === folderPath) || null;
  const notesError = notesDetachError(id, folderPath, { removesCheckout: folder?.mode === 'worktree' && !!opts.removeWorktree });
  if (notesError) return { error: notesError };
  const removesCheckout = folder?.mode === 'worktree' && !!opts.removeWorktree;
  const workdirError = folder ? workdirDetachError(id, folderPath, { removesCheckout }) : null;
  if (workdirError) return { error: workdirError, code: 'WORKDIR' };
  recordWorkdirSessions();
  let worktreeRemoved = false;
  if (folder?.mode === 'worktree') {
    if (opts.removeWorktree && fs.existsSync(folder.path)) {
      try {
        await git.worktreeRemove(folder.sourcePath, folder.path, { force: !!opts.force });
        worktreeRemoved = true;
      } catch (err) {
        return { error: `Could not remove the worktree: ${err.message}`, dirty: git.isDirtyWorktreeError(err) };
      }
    }
  }
  db.deleteProjectFolder(id, folderPath);
  // A default or track cwd that pointed into the detached folder falls back
  // to the project folder rather than a place the project no longer works in.
  // Read again: removing a worktree waited, and the working directory may have
  // been moved into it meanwhile.
  const defaultCwd = db.getProject(id)?.defaultCwd;
  if (defaultCwd && inFolders(defaultCwd, [{ path: folderPath }])
      && (worktreeRemoved || !inFolders(defaultCwd, db.listProjectFolders(id)))) {
    db.updateProject(id, { defaultCwd: null, workdirSince: null });
    recordWorkdirSessions();
  }
  for (const track of db.listTracks(id)) {
    if (track.cwd && isInside(realOrResolved(track.cwd), realOrResolved(folderPath))) db.updateTrack(track.id, { cwd: null });
  }
  db.updateProject(id, { modified: new Date().toISOString() });
  await syncProjectBrief(id);
  notifyRendererProjectsChanged();
  return { ok: true, project: loadProjectNode(id), worktreeRemoved };
}

/** Source repository of a project worktree folder, for task inheritance. */
function worktreeParentFor(folderPath) {
  if (!folderPath) return null;
  const folder = db.listAllProjectFolders().find(f => f.mode === 'worktree' && f.path === folderPath);
  return folder?.sourcePath || null;
}

/**
 * Attach a worktree that already exists (made in the Worktrees tab, by Claude,
 * or by hand) as a worktree folder of the project. Git is not run: the
 * caller has checked that folderPath is a worktree of sourcePath.
 */
async function registerWorktreeFolder(projectId, { path: folderPath, sourcePath, branch } = {}) {
  const row = db.getProject(projectId);
  if (!row) return { error: 'Project not found' };
  const target = typeof folderPath === 'string' ? path.resolve(folderPath) : '';
  const source = typeof sourcePath === 'string' ? path.resolve(sourcePath) : '';
  if (!target || !isDirectory(target)) return { error: `Not a directory: ${folderPath}` };
  if (!source || !isDirectory(source)) return { error: `Not a directory: ${sourcePath}` };
  const existing = db.listProjectFolders(projectId);
  if (existing.some(f => realOrResolved(f.path) === realOrResolved(target))) return { error: 'That folder is already attached' };
  const sortOrder = existing.reduce((max, f) => Math.max(max, f.sortOrder || 0), -1) + 1;
  const folder = { path: target, mode: 'worktree', sourcePath: source, branch: typeof branch === 'string' ? branch : '' };
  db.upsertProjectFolder({ projectId, ...folder, sortOrder });
  db.updateProject(projectId, { modified: new Date().toISOString() });
  await syncProjectBrief(projectId);
  notifyRendererProjectsChanged();
  return { ok: true, project: loadProjectNode(projectId), folder };
}

/**
 * The rows of a folder that is now at another path: its own, the default,
 * notes and track folders that pointed inside it, and the source of the
 * worktrees made from a repository inside it. Synchronous, so no other write
 * can come between the read and these.
 */
function moveFolderRows(projectId, from, to) {
  const row = db.getProject(projectId);
  const moveInside = (cwd) => {
    if (!cwd) return null;
    const resolved = path.resolve(cwd);
    if (!projectNotes.within(from, resolved)) return null;
    return path.join(to, path.relative(from, resolved));
  };
  const folders = db.listProjectFolders(projectId);
  const folder = folders.find(f => path.resolve(f.path) === from);
  if (folder) {
    // A target already attached keeps its own row, unless a worktree moved
    // there: its mode, source and branch replace a stale row. The new row goes
    // in before the old one goes out, so a failure cannot leave the folder
    // detached.
    const targets = folders.filter(f => f !== folder && projectNotes.samePath(f.path, to));
    if (folder.mode === 'worktree' || !targets.length) {
      db.upsertProjectFolder({ ...folder, projectId, path: to });
      // Another spelling of the target would stay as a second row.
      for (const stale of targets) if (stale.path !== to) db.deleteProjectFolder(projectId, stale.path);
    }
    db.deleteProjectFolder(projectId, folder.path);
  }
  for (const worktree of db.listProjectFolders(projectId)) {
    const sourcePath = worktree.mode === 'worktree' && moveInside(worktree.sourcePath);
    if (sourcePath) db.upsertProjectFolder({ ...worktree, projectId, sourcePath });
  }
  const defaultCwd = moveInside(row.defaultCwd);
  if (defaultCwd) db.updateProject(projectId, { defaultCwd });
  const notesDir = moveInside(row.notesDir);
  if (notesDir) db.updateProject(projectId, { notesDir });
  for (const track of db.listTracks(projectId)) {
    const cwd = moveInside(track.cwd);
    if (cwd) db.updateTrack(track.id, { cwd });
  }
  db.updateProject(projectId, { modified: new Date().toISOString() });
  return { folder: !!folder, notesDir: !!notesDir };
}

/**
 * A folder of the project moved on disk (git worktree move): carry its row,
 * and the default and track cwds that pointed inside it, to the new path.
 * Sessions keep the cwd they ran in; only what starts new sessions moves.
 */
async function moveFolderPath(projectId, fromPath, toPath) {
  if (!db.getProject(projectId)) return { error: 'Project not found' };
  const from = path.resolve(String(fromPath || ''));
  const to = path.resolve(String(toPath || ''));
  if (from === to) return { ok: true, moved: false, project: loadProjectNode(projectId) };
  recordWorkdirSessions();
  const moved = moveFolderRows(projectId, from, to);
  recordWorkdirSessions();
  if (moved.folder || moved.notesDir) await syncProjectBrief(projectId);
  if (moved.notesDir) refreshPlanWatchers();
  notifyRendererProjectsChanged();
  return { ok: true, moved: moved.folder, project: loadProjectNode(projectId) };
}

// --- Launch context ---

/**
 * Extra directories for a session that belongs to a project: the project
 * folder and every attached folder, except the cwd itself and anything
 * already under it. A parent of the cwd (the project folder above a worktree,
 * a repo above a track that starts in one of its subfolders) is added too:
 * the CLI only edits under the cwd unless told otherwise, and the plan and
 * todos live in the project folder. Claude loads CLAUDE.md from added
 * directories when CLAUDE_CODE_ADDITIONAL_DIRECTORIES_CLAUDE_MD is set, so a
 * session started in a repo still gets the brief and a session started in the
 * project folder sees each repo's instructions.
 *
 * One exception: a session working in a worktree is not given the other
 * checkouts of that repository, or the agent could edit the wrong one. It
 * still gets the notes folder when that lives in one of them. newWorktree: the
 * CLI is about to be asked for a worktree of the cwd's repository.
 */
function launchContext(projectId, cwd, { newWorktree = false } = {}) {
  const project = db.getProject(projectId);
  if (!project) return null;
  const real = realOrResolved(cwd || project.root);
  const folders = db.listProjectFolders(projectId);
  const candidates = [project.root, ...folders.map(f => f.path)];
  // Starting inside a project worktree: the caller must not ask the CLI for
  // another worktree on top of it.
  const worktree = folders.some(f => f.mode === 'worktree' && isInside(real, realOrResolved(f.path)));
  const leavesCwd = newWorktree && !worktree;
  const elsewhere = otherCheckoutTest(real, { newWorktree: leavesCwd });
  const addDirs = [];
  for (const p of candidates) {
    const realP = realOrResolved(p);
    if (realP === real || isInside(realP, real)) continue;
    if (p !== project.root && elsewhere(p)) continue;
    if (!addDirs.includes(p)) addDirs.push(p);
  }
  // Attached folders only: a repository that left the project is not handed back.
  const notes = project.notesDir;
  if (notes && elsewhere(notes) && isDirectory(notes) && inFolders(notes, folders)
      && !addDirs.some(p => isInside(realOrResolved(notes), realOrResolved(p)))) {
    addDirs.push(notes);
  }
  return {
    addDirs,
    env: addDirs.length ? { CLAUDE_CODE_ADDITIONAL_DIRECTORIES_CLAUDE_MD: '1' } : {},
    worktree,
  };
}

/** addDirs travels as a comma-separated string (see harnesses buildLaunchArgs). */
function mergeAddDirs(existing, extra) {
  const list = String(existing || '').split(',').map(s => s.trim()).filter(Boolean);
  for (const dir of extra || []) if (!list.includes(dir)) list.push(dir);
  return list.join(',');
}

// --- Tracks ---

/**
 * Where sessions start, for a project's default or a track. It has to be the
 * project folder, an attached folder, or somewhere inside one of them; null
 * means "not set" (the project folder, or for a track the project's default).
 * Returns { cwd } or { error }.
 */
function normalizeCwdWithinProject(project, cwd) {
  if (cwd === undefined || cwd === null || cwd === '') return { cwd: null };
  if (typeof cwd !== 'string' || !path.isAbsolute(cwd)) return { error: 'Folder must be an absolute path' };
  const resolved = path.resolve(cwd);
  if (!isDirectory(resolved)) return { error: `Not a directory: ${resolved}` };
  const real = realOrResolved(resolved);
  const allowed = [project.root, ...db.listProjectFolders(project.id).map(f => f.path)];
  if (!allowed.some(p => isInside(real, realOrResolved(p)))) {
    return { error: 'Folder must be the project folder, an attached folder, or inside one of them' };
  }
  return { cwd: resolved };
}
const normalizeTrackCwd = normalizeCwdWithinProject;

function normalizeTrackCli(cli) {
  if (cli === undefined || cli === null || cli === '') return { cli: null };
  if (typeof cli !== 'string' || !isHarnessId(cli)) return { error: `Unknown CLI: ${cli}` };
  return { cli };
}

function createTrack(projectId, spec) {
  const project = db.getProject(projectId);
  if (!project) return { error: 'Project not found' };
  const name = typeof spec?.name === 'string' ? spec.name.trim() : '';
  if (!name) return { error: 'Track name is required' };
  const cwd = normalizeTrackCwd(project, spec.cwd);
  if (cwd.error) return { error: cwd.error };
  const cli = normalizeTrackCli(spec.cli);
  if (cli.error) return { error: cli.error };
  const existing = db.listTracks(projectId);
  const sortOrder = existing.reduce((max, t) => Math.max(max, t.sortOrder || 0), -1) + 1;
  const row = {
    id: crypto.randomUUID(), projectId, name, cwd: cwd.cwd, cli: cli.cli,
    status: 'active', sortOrder, created: new Date().toISOString(),
  };
  db.insertTrack(row);
  db.updateProject(projectId, { modified: row.created });
  notifyRendererProjectsChanged();
  return { ok: true, track: trackNode(row), project: loadProjectNode(projectId) };
}

function updateTrack(id, patch) {
  const track = db.getTrack(id);
  if (!track) return { error: 'Track not found' };
  const project = db.getProject(track.projectId);
  if (!project) return { error: 'Project not found' };
  const clean = {};
  if (typeof patch?.name === 'string') {
    const name = patch.name.trim();
    if (!name) return { error: 'Track name is required' };
    clean.name = name;
  }
  if (patch?.cwd !== undefined) {
    const cwd = normalizeTrackCwd(project, patch.cwd);
    if (cwd.error) return { error: cwd.error };
    clean.cwd = cwd.cwd;
  }
  if (patch?.cli !== undefined) {
    const cli = normalizeTrackCli(patch.cli);
    if (cli.error) return { error: cli.error };
    clean.cli = cli.cli;
  }
  if (patch?.status !== undefined) {
    if (!PROJECT_STATUSES.has(patch.status)) return { error: `Unknown status: ${patch.status}` };
    clean.status = patch.status;
  }
  if (patch?.sortOrder !== undefined) clean.sortOrder = Number(patch.sortOrder) || 0;
  if (!Object.keys(clean).length) return { ok: true, track: trackNode(track) };
  db.updateTrack(id, clean);
  db.updateProject(track.projectId, { modified: new Date().toISOString() });
  notifyRendererProjectsChanged();
  return { ok: true, track: trackNode(db.getTrack(id)) };
}

/** Sessions keep their project and a snapshot of the deleted track's name. */
function deleteTrack(id, { archiveSessions = false } = {}) {
  const track = db.getTrack(id);
  if (!track) return { error: 'Track not found' };
  const sessionIds = db.deleteTrack(id, { archiveSessions }) || [];
  db.updateProject(track.projectId, { modified: new Date().toISOString() });
  notifyRendererProjectsChanged();
  return { ok: true, projectId: track.projectId, formerTrackName: track.name, sessionIds };
}

// --- Schedules ---
// A saved prompt plus a time. When it fires, the renderer starts an ordinary
// session with the prompt as its first message (initialPrompt) and the
// schedule's id on the launch options, so the session row can show where it
// came from. A row lives in exactly one place: with a projectId it belongs to
// the project view (under trackId, null = General) and runs in the track's
// cwd; without one it is a folder schedule listed on the Sessions tab under
// `cwd`. Timing is fields, not cron, except for rows imported from the old
// schedule-*.md files (every = 'cron').

const SCHEDULE_TIMING_KEYS = ['every', 'atHour', 'atMinute', 'weekday', 'cron'];

/** Validate the timing fields of a spec. Returns { timing } or { error }. */
function normalizeScheduleTiming(spec, existing = null) {
  const every = spec.every === undefined ? existing?.every : spec.every;
  if (!scheduleTime.EVERY_VALUES.has(every)) return { error: 'Pick when the task runs' };
  const pick = (key, lo, hi, fallback) => {
    const raw = spec[key] === undefined ? existing?.[key] : spec[key];
    if (raw === null || raw === undefined || raw === '') return fallback;
    const n = Number(raw);
    if (!Number.isInteger(n) || n < lo || n > hi) return { error: `${key} must be between ${lo} and ${hi}` };
    return n;
  };
  const timing = { every, atHour: null, atMinute: null, weekday: null, cron: null };
  if (every === 'cron') {
    // Only an imported file gets here, and the dialog never edits the cron:
    // picking a preset replaces it. Keep whatever the row already has.
    const cron = spec.cron === undefined ? existing?.cron : spec.cron;
    if (typeof cron !== 'string' || cron.trim().split(/\s+/).length !== 5) return { error: 'A cron schedule needs five fields' };
    timing.cron = cron.trim();
    return { timing };
  }
  if (every === 'hour' || every === 'day' || every === 'weekdays' || every === 'week') {
    const m = pick('atMinute', 0, 59, 0);
    if (m?.error) return m;
    timing.atMinute = m;
  }
  if (every === 'day' || every === 'weekdays' || every === 'week') {
    const h = pick('atHour', 0, 23, 9);
    if (h?.error) return h;
    timing.atHour = h;
  }
  if (every === 'week') {
    const d = pick('weekday', 0, 6, 1);
    if (d?.error) return d;
    timing.weekday = d;
  }
  return { timing };
}

/** Where a schedule belongs: { projectId, trackId, cwd } or { error }. */
function normalizeSchedulePlace(spec) {
  const projectId = spec.projectId || null;
  if (projectId) {
    const project = db.getProject(projectId);
    if (!project) return { error: 'Project not found' };
    let trackId = spec.trackId || null;
    if (trackId) {
      const track = db.getTrack(trackId);
      if (!track || track.projectId !== projectId) return { error: 'Track not found in that project' };
    }
    return { projectId, trackId, cwd: null };
  }
  const cwd = typeof spec.cwd === 'string' ? spec.cwd.trim() : '';
  if (!cwd || !path.isAbsolute(cwd)) return { error: 'A folder schedule needs a folder' };
  if (!isDirectory(cwd)) return { error: `Not a directory: ${cwd}` };
  return { projectId: null, trackId: null, cwd: path.resolve(cwd) };
}

function listSchedules() {
  return db.listSchedules().map(scheduleNode);
}

function normalizeScheduleConfig(value) {
  try {
    const config = sessionConfig.normalizeByCli(value);
    for (const runtime of Object.keys(config)) {
      if (!isHarnessId(runtime)) return { error: `Unknown CLI: ${runtime}` };
    }
    return { config };
  } catch (err) { return { error: err.message }; }
}

function createSchedule(spec) {
  const name = typeof spec?.name === 'string' ? spec.name.trim() : '';
  if (!name) return { error: 'Give the task a name' };
  const prompt = typeof spec?.prompt === 'string' ? spec.prompt.trim() : '';
  if (!prompt) return { error: 'The task needs a prompt' };
  const place = normalizeSchedulePlace(spec || {});
  if (place.error) return { error: place.error };
  const timing = normalizeScheduleTiming(spec || {});
  if (timing.error) return { error: timing.error };
  const cli = normalizeTrackCli(spec.cli);
  if (cli.error) return { error: cli.error };
  const config = normalizeScheduleConfig(spec.sessionConfig === undefined ? {} : spec.sessionConfig);
  if (config.error) return config;
  const row = {
    id: crypto.randomUUID(), name, ...place, prompt, ...timing.timing, cli: cli.cli,
    sessionConfig: config.config,
    enabled: spec.enabled !== false, catchUp: !!spec.catchUp,
    sourceFile: typeof spec.sourceFile === 'string' ? spec.sourceFile : null,
    created: new Date().toISOString(),
  };
  db.insertSchedule(row);
  if (row.projectId) db.updateProject(row.projectId, { modified: row.created });
  notifyRendererProjectsChanged();
  return { ok: true, schedule: scheduleNode(db.getSchedule(row.id)) };
}

function updateSchedule(id, patch) {
  const row = db.getSchedule(id);
  if (!row) return { error: 'Schedule not found' };
  const clean = {};
  if (patch?.sessionConfig !== undefined) {
    const config = normalizeScheduleConfig(patch.sessionConfig);
    if (config.error) return config;
    clean.sessionConfig = config.config;
  }
  if (typeof patch?.name === 'string') {
    const name = patch.name.trim();
    if (!name) return { error: 'Give the task a name' };
    clean.name = name;
  }
  if (typeof patch?.prompt === 'string') {
    const prompt = patch.prompt.trim();
    if (!prompt) return { error: 'The task needs a prompt' };
    clean.prompt = prompt;
  }
  // A schedule can move between tracks of its project, but never between a
  // project and a folder: that is a different row in a different place.
  if (patch?.trackId !== undefined) {
    if (!row.projectId) return { error: 'A folder schedule has no track' };
    const trackId = patch.trackId || null;
    if (trackId) {
      const track = db.getTrack(trackId);
      if (!track || track.projectId !== row.projectId) return { error: 'Track not found in that project' };
    }
    clean.trackId = trackId;
  }
  if (SCHEDULE_TIMING_KEYS.some(k => patch?.[k] !== undefined)) {
    const timing = normalizeScheduleTiming(patch, row);
    if (timing.error) return { error: timing.error };
    Object.assign(clean, timing.timing);
  }
  if (patch?.cli !== undefined) {
    const cli = normalizeTrackCli(patch.cli);
    if (cli.error) return { error: cli.error };
    clean.cli = cli.cli;
  }
  if (patch?.enabled !== undefined) clean.enabled = !!patch.enabled;
  if (patch?.catchUp !== undefined) clean.catchUp = !!patch.catchUp;
  if (!Object.keys(clean).length) return { ok: true, schedule: scheduleNode(row) };
  db.updateSchedule(id, clean);
  if (row.projectId) db.updateProject(row.projectId, { modified: new Date().toISOString() });
  notifyRendererProjectsChanged();
  return { ok: true, schedule: scheduleNode(db.getSchedule(id)) };
}

function deleteSchedule(id) {
  const row = db.getSchedule(id);
  if (!row) return { error: 'Schedule not found' };
  db.deleteSchedule(id);
  if (row.projectId) db.updateProject(row.projectId, { modified: new Date().toISOString() });
  notifyRendererProjectsChanged();
  return { ok: true };
}

/**
 * Why a schedule is not firing right now, in words, or null when it would.
 * Pausing is derived: a done project or track pauses its schedules and
 * reopening resumes them, with nothing stored.
 */
function schedulePausedReason(row) {
  if (!row.enabled) return 'off';
  if (!row.projectId) return null;
  const project = db.getProject(row.projectId);
  if (!project) return 'project missing';
  if (project.status === 'done') return 'project done';
  if (row.trackId) {
    const track = db.getTrack(row.trackId);
    if (track && track.status === 'done') return 'track done';
  }
  return null;
}

/**
 * Everything the renderer needs to start the session for a schedule, resolved
 * now rather than stored: a project schedule runs where its track's sessions
 * start, so moving the track moves it. { schedule, target, runtime } or
 * { error }.
 */
function resolveScheduleLaunch(id) {
  const row = db.getSchedule(id);
  if (!row) return { error: 'Schedule not found' };
  const context = resolveScheduleContext(row);
  if (context.error) return context;
  if (!isDirectory(context.target.projectPath)) return { error: `Not a directory: ${context.target.projectPath}` };
  return { schedule: scheduleNode(row), ...context };
}

// Shared by the dialog's preview and the actual launch. Defaults are resolved
// from the current track/project folder, never copied into the schedule row.
function resolveScheduleContext(row) {
  let target;
  let runtime = row.cli || null;
  if (row.projectId) {
    const project = db.getProject(row.projectId);
    if (!project) return { error: 'Project not found' };
    const track = row.trackId ? db.getTrack(row.trackId) : null;
    if (row.trackId && (!track || track.projectId !== project.id)) return { error: 'Track not found in that project' };
    target = {
      projectPath: track?.cwd || project.defaultCwd || project.root,
      projectId: project.id,
      trackId: track ? track.id : null,
      projectName: project.name,
    };
    if (!runtime && track?.cli) runtime = track.cli;
  } else {
    if (typeof row.cwd !== 'string' || !path.isAbsolute(row.cwd)) return { error: 'A folder schedule needs a folder' };
    target = { projectPath: row.cwd, projectId: null, trackId: null, projectName: null };
  }
  return { target, runtime: runtime || 'claude' };
}

/**
 * The schedules that should fire in the minute containing `now`. `isBusy`
 * says whether a session id is still working (the CLI busy, not merely the
 * terminal open): a schedule whose last run has not finished is skipped
 * rather than doubled up.
 */
function dueSchedules(now, isBusy = () => false) {
  const out = [];
  for (const row of db.listSchedules()) {
    if (schedulePausedReason(row)) continue;
    if (!scheduleTime.dueThisMinute(row, now)) continue;
    if (row.lastSessionId && isBusy(row.lastSessionId)) {
      log.info?.(`[schedule] Skipping ${row.name} — previous run still working`);
      continue;
    }
    out.push(row.id);
  }
  return out;
}

/** Schedules that asked to catch up and were due while the app was closed. */
function missedSchedules(now, isBusy = () => false) {
  const out = [];
  for (const row of db.listSchedules()) {
    if (schedulePausedReason(row)) continue;
    if (!scheduleTime.missedRun(row, now.getTime())) continue;
    if (row.lastSessionId && isBusy(row.lastSessionId)) continue;
    out.push(row.id);
  }
  return out;
}

/** Called from open-terminal when the launch options name a schedule. */
function recordScheduleRun(scheduleId, sessionId) {
  if (!scheduleId || !db.getSchedule(scheduleId)) return false;
  db.recordScheduleRun(scheduleId, sessionId, new Date().toISOString());
  notifyRendererProjectsChanged();
  return true;
}

/** Preserve the old runner's options without inheriting new folder defaults. */
function legacyScheduleConfig(cli = {}) {
  return sessionConfig.normalizeByCli({ claude: {
    permissionMode: cli['permission-mode'] === 'default' ? null : cli['permission-mode'] || 'acceptEdits',
    allowedTools: cli['allowed-tools'] || 'Bash,Read,Write,Edit,Glob,Grep,WebFetch,WebSearch',
    appendSystemPrompt: cli['append-system-prompt'] || '',
    addDirs: cli['add-dirs'] || '',
    dangerouslySkipPermissions: false,
    worktree: false, worktreeName: '', chrome: false, mcpEmulation: false,
    preLaunchCmd: '', customArgs: '',
    // The old runner passed --model. Effort did not exist, so it is pinned
    // unset rather than picking up a folder default the old run never had.
    model: cli.model || '',
    effort: '',
    // Budget is deliberately omitted from legacy migration.
  } });
}

/**
 * Import each old file-based schedule once. Each schedule-*.md becomes
 * a folder schedule on the folder it sits in. The file stays the source of
 * truth: the prompt tells the CLI to read it. Returns how many were imported.
 */
function importLegacySchedules(scanned) {
  // The old global completion flag could represent an empty or partial scan.
  // Only individual files committed to the import ledger count as finished.
  // Ledger entries outlive deleted schedules so retries cannot resurrect them.
  const existing = new Set(db.getImportedScheduleFiles());
  let count = 0;
  for (const s of scanned || []) {
    if (!s.filePath || existing.has(s.filePath)) continue;
    if (!isDirectory(s.projectPath)) continue;
    let config;
    try {
      config = legacyScheduleConfig(s.cli);
    } catch (err) {
      // An invalid file must not prevent other imports or mark itself complete.
      log.error?.(`[schedule] Failed to import ${s.filePath}: ${err.message}`);
      continue;
    }
    const preset = scheduleTime.presetFromCron(s.cron);
    const timing = preset
      ? { every: preset.every, atHour: preset.atHour ?? null, atMinute: preset.atMinute ?? null, weekday: preset.weekday ?? null, cron: null }
      : { every: 'cron', atHour: null, atMinute: null, weekday: null, cron: String(s.cron).trim() };
    const imported = db.importLegacySchedule({
      id: crypto.randomUUID(),
      name: s.name || path.basename(s.filePath, '.md').replace(/^schedule-/, ''),
      projectId: null, trackId: null, cwd: s.projectPath,
      prompt: `Run the scheduled task defined in ${s.filePath}. Read that file and follow its instructions.`,
      ...timing,
      cli: 'claude', sessionConfig: config, enabled: s.enabled !== false, catchUp: false,
      sourceFile: s.filePath,
      created: new Date().toISOString(),
    });
    existing.add(s.filePath);
    if (imported) count++;
  }
  if (count) notifyRendererProjectsChanged();
  return count;
}

// --- Session assignment ---

/** Explicitly file a session. projectId null clears both ids. */
function assignSession(sessionId, projectId, trackId) {
  if (!sessionId) return { error: 'Session id is required' };
  if (!projectId) {
    db.setSessionAssignment(sessionId, null, null, { exclude: true });
    notifyRendererProjectsChanged();
    return { ok: true };
  }
  if (!db.getProject(projectId)) return { error: 'Project not found' };
  let cleanTrack = null;
  if (trackId) {
    const track = db.getTrack(trackId);
    if (!track || track.projectId !== projectId) return { error: 'Track not found in that project' };
    cleanTrack = trackId;
  }
  db.setSessionAssignment(sessionId, projectId, cleanTrack);
  notifyRendererProjectsChanged();
  return { ok: true };
}

/**
 * Called from open-terminal for a brand-new session whose launch options carry
 * a projectId. Returns the assignment that was recorded, or null.
 */
function recordLaunchAssignment(sessionId, options) {
  const projectId = options?.projectId;
  if (!projectId || !db.getProject(projectId)) return null;
  let trackId = options?.trackId || null;
  if (trackId) {
    const track = db.getTrack(trackId);
    if (!track || track.projectId !== projectId) trackId = null;
  }
  db.setSessionAssignment(sessionId, projectId, trackId);
  return { projectId, trackId };
}

const BULK_MAX = 10000;
const SESSION_ID_MAX = 200;

/**
 * File several existing sessions into a project. One already filed, or unknown
 * to the session index, is ignored. { ok, assigned, ignored }.
 */
function assignSessions(projectId, sessionIds) {
  if (typeof projectId !== 'string' || !db.getProject(projectId)) return { error: 'Project not found' };
  if (!Array.isArray(sessionIds) || sessionIds.length > BULK_MAX
      || !sessionIds.every(id => typeof id === 'string' && id && id.length <= SESSION_ID_MAX)) {
    return { error: 'A list of session ids is required' };
  }
  const unique = [...new Set(sessionIds)];
  // A session under another project's folder belongs to it without being filed.
  const resolve = createResolver(db.listProjects(), { workdir: false });
  const free = unique.filter(id => {
    const session = db.getCachedSession(id);
    if (!session) return false;
    const found = resolve({ projectPath: session.projectPath });
    return !found || found.projectId === projectId;
  });
  const assigned = db.assignFreeSessions(projectId, free);
  if (assigned) notifyRendererProjectsChanged();
  return { ok: true, assigned, ignored: unique.length - assigned };
}

/**
 * The existing sessions of a directory, whatever their date, that a project
 * based there could take. Those filed in a project (or under its folder) are
 * only counted. { ok, sessionIds, assignedElsewhere }. Read only.
 */
function sessionCandidates(folderPath) {
  if (typeof folderPath !== 'string' || !path.isAbsolute(folderPath) || !isDirectory(folderPath)) {
    return { error: 'Folder must be an existing directory' };
  }
  const base = realOrResolved(folderPath);
  const resolve = createResolver(db.listProjects(), { workdir: false });
  const sessionIds = [];
  let assignedElsewhere = 0;
  for (const session of cachedSessions()) {
    if (!session.projectPath || !directoryMatch(realOrResolved(session.projectPath), base)) continue;
    // A removal does not hide a session from this explicit offer.
    if (resolve({ ...session, projectExcluded: false })) assignedElsewhere++;
    else sessionIds.push(session.sessionId);
  }
  return { ok: true, sessionIds, assignedElsewhere };
}

/**
 * The project whose context a session is launched with, or null. A match through
 * a working directory is recorded at once. A fork is a new session, dated by
 * its own creation; it inherits its source's removal.
 */
function launchProjectId(sessionId, cwd, { isNew = false, forkFrom = null } = {}) {
  const meta = db.getMeta(sessionId);
  if (forkFrom && !meta?.projectId && db.getMeta(forkFrom)?.projectExcluded) {
    db.copySessionAssignment(forkFrom, sessionId);
    return null;
  }
  const rows = db.listProjects();
  const filed = createResolver(rows, { workdir: false })({
    projectId: meta?.projectId,
    projectExcluded: meta?.projectExcluded,
    projectPath: cwd,
  });
  if (filed) return filed.projectId;
  if (meta?.projectExcluded) return null;
  const cached = db.getCachedSession(sessionId);
  const projectId = createWorkdirMatcher(rows)?.({
    ...(cached || { created: isNew ? new Date().toISOString() : null }),
    projectPath: cwd,
  });
  if (!projectId) return null;
  db.assignFreeSessions(projectId, [sessionId], { keepExcluded: true });
  return projectId;
}

// --- The tree ---

/** The project whose root contains cwd, or null. Explicit filing beats this. */
function projectForCwd(cwd, projectRows) {
  if (!cwd) return null;
  const real = realOrResolved(cwd);
  const rows = projectRows || db.listProjects();
  for (const row of rows) {
    if (isInside(real, realOrResolved(row.root))) return row;
  }
  return null;
}

/**
 * Every project with its folders, tracks and sessions. Sessions come from the
 * same buildProjectsFromCache() the Sessions tab uses, so a row here is the
 * exact object the sidebar already knows how to render.
 */
function buildProjectTree(showArchived) {
  const projectRows = db.listProjects();
  if (!projectRows.length) return { projects: [] };

  const folderRows = db.listAllProjectFolders();
  const trackRows = db.listAllTracks();
  const scheduleRows = db.listSchedules();
  const byId = new Map();
  for (const row of projectRows) {
    byId.set(row.id, projectNode(
      row,
      folderRows.filter(f => f.projectId === row.id),
      trackRows.filter(t => t.projectId === row.id),
      scheduleRows.filter(t => t.projectId === row.id)
    ));
  }
  const resolve = createResolver(projectRows, { workdir: false });

  const folders = buildProjectsFromCache(showArchived) || [];
  for (const folder of folders) {
    for (const session of folder.sessions || []) {
      const found = resolve(session);
      if (!found) continue;
      const node = byId.get(found.projectId);
      const track = session.trackId ? node.tracks.find(t => t.id === session.trackId) : null;
      (track ? track.sessions : node.sessions).push(session);
    }
  }

  const byModified = (a, b) => new Date(b.modified || 0) - new Date(a.modified || 0);
  const projects = [];
  for (const node of byId.values()) {
    node.sessions.sort(byModified);
    let latest = null;
    let count = node.sessions.length;
    for (const s of node.sessions) if (!latest || s.modified > latest) latest = s.modified;
    for (const track of node.tracks) {
      track.sessions.sort(byModified);
      count += track.sessions.length;
      for (const s of track.sessions) if (!latest || s.modified > latest) latest = s.modified;
    }
    node.lastActivity = latest;
    node.sessionCount = count;
    projects.push(node);
  }

  projects.sort((a, b) => {
    if (a.status !== b.status) return a.status === 'active' ? -1 : 1;
    const aKey = a.status === 'active' ? (a.lastActivity || a.modified) : a.modified;
    const bKey = b.status === 'active' ? (b.lastActivity || b.modified) : b.modified;
    return new Date(bKey || 0) - new Date(aKey || 0);
  });

  return { projects };
}

// --- Plan tracker and todos ---
//
// plan-tracker.md and todos.md are parsed with public/plan-parser.js, the same
// code the page uses. Ticks are written line by line so the rest of the file
// stays as the agent wrote it. A watcher on each project folder notices ticks
// made by a session and records which session did them (plan_links), which is
// how a phase shows the sessions that worked on it.

const TRACKER_FILE = 'plan-tracker.md';
const TODOS_FILE = 'todos.md';
const PLAN_FILE_BY_KIND = { plan: TRACKER_FILE, todos: TODOS_FILE };

function readTextOrEmpty(filePath) {
  try { return fs.readFileSync(filePath, 'utf8'); } catch { return ''; }
}

function hasBody(content) {
  return String(content || '').replace(/<!--[\s\S]*?-->/g, '').split(/\r?\n/)
    .some(line => line.trim() && !/^#\s/.test(line.trim()));
}

/** Everything the Plan tab shows: parsed tracker and todos, which files exist, and the session links. */
function readProjectPlan(projectId) {
  const project = db.getProject(projectId);
  if (!project) return { error: 'Project not found' };
  const planPath = notesPath(project, 'plan.md');
  const trackerPath = notesPath(project, TRACKER_FILE);
  const todosPath = notesPath(project, TODOS_FILE);
  const notes = ['plan.md', TRACKER_FILE, TODOS_FILE].map(name => resolveNote(project, name));
  const [planNote, trackerNote, todosNote] = notes;
  const text = (note) => (note.error ? '' : readTextOrEmpty(note.filePath));
  return {
    ok: true,
    plan: planParser.parsePlan(text(trackerNote)),
    todos: planParser.parseTodos(text(todosNote)),
    links: db.listPlanLinks(projectId),
    planPath, trackerPath, todosPath,
    hasPlan: hasBody(text(planNote)),
    hasTracker: !trackerNote.error && fs.existsSync(trackerPath),
    hasTodos: !todosNote.error && fs.existsSync(todosPath),
    notesError: notes.find(note => note.error)?.error || null,
  };
}

/** Tick or untick one line of the tracker ('plan') or the todos ('todos'). */
function setPlanItem(projectId, kind, lineNo, done) {
  const project = db.getProject(projectId);
  if (!project) return { error: 'Project not found' };
  const name = PLAN_FILE_BY_KIND[kind];
  if (!name) return { error: `Unknown file: ${kind}` };
  const { filePath, error } = resolveNote(project, name);
  if (error) return { error };
  if (!fs.existsSync(filePath)) return { error: `${name} does not exist yet` };
  const result = planParser.toggleLine(fs.readFileSync(filePath, 'utf8'), Number(lineNo), !!done);
  if (!result.ok) return { error: 'That line is not a checkbox' };
  fs.writeFileSync(filePath, result.content, 'utf8');
  // The page did this, not a session: the watcher must not link it.
  planWatchers.get(projectId)?.snapshots.set(name, result.content);
  return { ok: true, text: result.text };
}

/** Rewrite the text of one checkbox line of the tracker ('plan') or the todos ('todos'). */
function editPlanItem(projectId, kind, lineNo, text) {
  const project = db.getProject(projectId);
  if (!project) return { error: 'Project not found' };
  const name = PLAN_FILE_BY_KIND[kind];
  if (!name) return { error: `Unknown file: ${kind}` };
  const { filePath, error } = resolveNote(project, name);
  if (error) return { error };
  if (!fs.existsSync(filePath)) return { error: `${name} does not exist yet` };
  if (!String(text || '').trim()) return { error: 'Nothing to save' };
  const result = planParser.setLineText(fs.readFileSync(filePath, 'utf8'), Number(lineNo), text);
  if (!result.ok) return { error: 'That line is not a checkbox' };
  fs.writeFileSync(filePath, result.content, 'utf8');
  planWatchers.get(projectId)?.snapshots.set(name, result.content);
  return { ok: true, text: result.text, previous: result.previous };
}

/** Append "- [ ] text" to the todos (or the tracker), creating the file when missing. */
function appendPlanItem(projectId, kind, text) {
  const project = db.getProject(projectId);
  if (!project) return { error: 'Project not found' };
  const name = PLAN_FILE_BY_KIND[kind];
  if (!name) return { error: `Unknown file: ${kind}` };
  const clean = String(text || '').trim();
  if (!clean) return { error: 'Nothing to add' };
  const { filePath, error } = prepareNoteWrite(project, name);
  if (error) return { error };
  const heading = `${project.name} ${kind === 'plan' ? 'plan tracker' : 'todos'}`;
  const exists = fs.existsSync(filePath);
  const content = planParser.appendItem(exists ? fs.readFileSync(filePath, 'utf8') : '', clean, heading);
  fs.writeFileSync(filePath, content, { encoding: 'utf8', flag: exists ? 'w' : 'wx' });
  planWatchers.get(projectId)?.snapshots.set(name, content);
  return { ok: true };
}

/** Remember which session started or finished an item. */
function recordPlanLink(projectId, kind, itemText, sessionId, linkKind) {
  if (!db.getProject(projectId) || !itemText || !sessionId) return false;
  db.insertPlanLink({ projectId, file: kind === 'todos' ? 'todos' : 'plan', itemText: String(itemText), sessionId, kind: linkKind, at: new Date().toISOString() });
  return true;
}

/**
 * Copy a plan-mode plan from ~/.claude/plans into the project as plan.md.
 * The tracker is left for a session to derive; the page says so.
 */
function adoptPlan(projectId, filename, { replace = false } = {}) {
  const project = db.getProject(projectId);
  if (!project) return { error: 'Project not found' };
  const source = path.join(plansDir, path.basename(String(filename || '')));
  if (!fs.existsSync(source)) return { error: 'That plan file no longer exists' };
  const current = resolveNote(project, 'plan.md');
  if (current.error) return { error: current.error };
  if (!replace && hasBody(readTextOrEmpty(current.filePath))) {
    return { error: 'plan.md already has content', exists: true };
  }
  const note = prepareNoteWrite(project, 'plan.md');
  if (note.error) return { error: note.error };
  const target = note.filePath;
  const mode = fs.existsSync(target) ? 0 : fs.constants.COPYFILE_EXCL;
  try { fs.copyFileSync(source, target, mode); } catch (err) { return { error: err.message }; }
  notifyRendererProjectsChanged();
  return { ok: true, planPath: target };
}

// The watcher: one fs.watch per project folder, looking only at the two
// checklist files. When a tick appears that the page did not make, the most
// recently started running session of that project gets the credit.
//
// Notes kept in a repository are polled instead (fs.watchFile): a checkout
// deletes and recreates docs/switchboard, or it does not exist yet, and a
// folder watch would be lost, or hold the folder open on Windows.
const planWatchers = new Map(); // projectId → { notesDir, polled, snapshots: Map<name, content>, close() }
let planCtx = null;             // { activeSessions, send }

function initPlanWatch(ctx) {
  planCtx = ctx;
  refreshPlanWatchers();
}

function refreshPlanWatchers() {
  if (!planCtx) return;
  const rows = db.listProjects();
  const byId = new Map(rows.map(r => [r.id, r]));
  for (const [id, entry] of planWatchers) {
    const row = byId.get(id);
    if (row && (row.notesDir || null) === entry.notesDir) continue;
    try { entry.close(); } catch {}
    planWatchers.delete(id);
  }
  for (const row of rows) {
    if (planWatchers.has(row.id)) continue;
    if (row.notesDir) startNotesPoll(row);
    else if (isDirectory(row.root)) startPlanWatcher(row);
  }
}

/** Collects changed file names and handles them once the writes settle. */
function changeQueue(projectId) {
  const pending = new Set();
  let timer = null;
  return {
    push(name) {
      pending.add(name);
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        timer = null;
        const names = [...pending];
        pending.clear();
        for (const n of names) {
          try { onPlanFileChanged(projectId, n); } catch (err) { log.error?.('[projects] plan watch failed', err); }
        }
      }, 300);
    },
    cancel() { if (timer) clearTimeout(timer); },
  };
}

function startPlanWatcher(row) {
  const snapshots = new Map();
  for (const name of [TRACKER_FILE, TODOS_FILE]) snapshots.set(name, readTextOrEmpty(path.join(row.root, name)));
  const queue = changeQueue(row.id);
  let watcher;
  try {
    watcher = fs.watch(row.root, (_event, filename) => {
      const name = String(filename || '');
      if (name !== TRACKER_FILE && name !== TODOS_FILE) return;
      queue.push(name);
    });
  } catch (err) {
    log.error?.(`[projects] could not watch ${row.root}`, err);
    return;
  }
  watcher.on('error', (err) => log.error?.(`[projects] watcher error for ${row.root}`, err));
  planWatchers.set(row.id, { notesDir: null, polled: false, snapshots, close() { queue.cancel(); watcher.close(); } });
}

function startNotesPoll(row) {
  const snapshots = new Map();
  const queue = changeQueue(row.id);
  // plan.md too: after a checkout the page has to redraw whatever moved.
  const watched = ['plan.md', TRACKER_FILE, TODOS_FILE].map(name => {
    // null: no file yet. Its ticks will not be anyone's work when it shows up.
    snapshots.set(name, readNoteText(row, name));
    const filePath = notesPath(row, name);
    const listener = (current, previous) => {
      // fs.watchFile reports a missing file once when it starts.
      if (current.mtimeMs || previous.mtimeMs) queue.push(name);
    };
    fs.watchFile(filePath, { interval: notePollMs }, listener);
    return [filePath, listener];
  });
  planWatchers.set(row.id, {
    notesDir: row.notesDir, polled: true, snapshots,
    close() {
      queue.cancel();
      for (const [filePath, listener] of watched) fs.unwatchFile(filePath, listener);
    },
  });
}

/** The running session of a project that most recently started, or null. */
function runningProjectSession(projectId) {
  let best = null;
  for (const [id, session] of planCtx.activeSessions || []) {
    if (session.exited || session.isPlainTerminal || session.projectId !== projectId) continue;
    const at = session._openedAt || 0;
    if (!best || at > best.at) best = { id: session.realSessionId || id, at };
  }
  return best ? best.id : null;
}

function onPlanFileChanged(projectId, name) {
  const project = db.getProject(projectId);
  const entry = planWatchers.get(projectId);
  if (!project || !entry) return;
  const text = readNoteText(project, name);
  const next = text ?? '';
  const before = entry.snapshots.get(name);
  const unknown = entry.polled && before === null;
  const prev = before || '';
  // A note a checkout removed keeps its last snapshot, so its return does not
  // count every ticked item as new. The page is still told: it did change.
  if (!entry.polled || text !== null) entry.snapshots.set(name, next);
  if (next === prev && !entry.polled) return;
  const ticked = planParser.tickedTexts(prev);
  const newly = unknown || name === 'plan.md' ? [] : [...planParser.tickedTexts(next)].filter(item => !ticked.has(item));
  if (newly.length) {
    const sessionId = runningProjectSession(projectId);
    if (sessionId) {
      for (const item of newly) recordPlanLink(projectId, name === TRACKER_FILE ? 'plan' : 'todos', item, sessionId, 'ticked');
    }
  }
  planCtx.send?.('project-plan-changed', projectId);
}

function stopPlanWatchers() {
  for (const entry of planWatchers.values()) { try { entry.close(); } catch {} }
  planWatchers.clear();
  // Until initPlanWatch is called again, creating a project starts no watcher
  // (a stray fs.watch keeps a process alive).
  planCtx = null;
}

// --- Live git state of attached folders ---
// A worktree's branch is stored when it is attached, but an in-place folder is
// on whatever its owner has checked out right now, so the renderer asks for
// this and shows it beside the folder. Cached per path so a page that
// re-renders often does not shell out to git each time.
const GIT_STATUS_TTL_MS = 30 * 1000;
const gitStatusCache = new Map(); // folder path → { at, status }

/** { git: false } | { git: true, branch, dirty, ahead, behind } for one folder, cached briefly. */
async function folderGitInfo(folderPath, { force = false } = {}) {
  const cached = gitStatusCache.get(folderPath);
  if (!force && cached && Date.now() - cached.at < GIT_STATUS_TTL_MS) return cached.status;
  let status = { git: false };
  try {
    if (await git.isGitRepo(folderPath)) status = { git: true, ...(await git.status(folderPath)) };
  } catch (err) {
    log.info('[projects] git status failed for', folderPath, err.message);
  }
  gitStatusCache.set(folderPath, { at: Date.now(), status });
  return status;
}

/** { ok, byPath: { [folderPath]: folderGitInfo(folderPath) } } for every folder of a project. */
async function folderGitStatus(projectId, { force = false } = {}) {
  if (!db.getProject(projectId)) throw new Error('Project not found');
  const byPath = {};
  await Promise.all(db.listProjectFolders(projectId).map(async (folder) => {
    byPath[folder.path] = await folderGitInfo(folder.path, { force });
  }));
  return { ok: true, byPath };
}

/** Detailed, read-only Git information for the repositories attached to a project. */
async function projectGitInfo(projectId) {
  if (!db.getProject(projectId)) throw new Error('Project not found');
  const folders = db.listProjectFolders(projectId);
  const repositories = await Promise.all(folders.map(async (folder) => ({
    path: folder.path,
    mode: folder.mode || 'in-place',
    sourcePath: folder.sourcePath || null,
    ...(await git.snapshot(folder.path)),
  })));
  return { ok: true, repositories };
}

/** Diff one changed file, restricted to a folder already attached to the project. */
async function projectGitDiff(projectId, folderPath, filePath) {
  if (!db.getProject(projectId)) throw new Error('Project not found');
  const folder = db.listProjectFolders(projectId).find(item => item.path === folderPath);
  if (!folder) throw new Error('Repository is not attached to this project');
  return { ok: true, ...(await git.fileDiff(folder.path, filePath)) };
}

// --- Git Graph tab (read-only): every function re-checks the exact same
// attached-folder boundary as projectGitDiff above before doing anything
// with folderPath. Payload assembly lives one layer down in
// git-graph-service.js; this section stays a thin boundary. ---

/** Throws the same way projectGitDiff does when folderPath is not attached to projectId. */
function requireAttachedFolder(projectId, folderPath) {
  if (!db.getProject(projectId)) throw new Error('Project not found');
  const folder = db.listProjectFolders(projectId).find(item => item.path === folderPath);
  if (!folder) throw new Error('Repository is not attached to this project');
  return folder;
}

/** Commits+refs+stashes+uncommitted for the Git Graph tab, paged. */
async function projectGitGraph(projectId, folderPath, opts) {
  const folder = requireAttachedFolder(projectId, folderPath);
  gitGraphService.ensureRepoWatch(folder.path).catch(() => {});
  return gitGraphService.getProjectGitGraph(folder.path, opts || {});
}

/** Full detail (body, file list) for one commit. */
async function projectGitGraphCommitDetail(projectId, folderPath, hash) {
  const folder = requireAttachedFolder(projectId, folderPath);
  return gitGraphService.getGitGraphCommitDetail(folder.path, hash);
}

/** File list for the Comparison view between two revisions (or the working tree). */
async function projectGitGraphCompareDetail(projectId, folderPath, fromHash, toHash) {
  const folder = requireAttachedFolder(projectId, folderPath);
  return gitGraphService.getGitGraphCompareDetail(folder.path, fromHash, toHash);
}

async function projectGitGraphFileAtRevision(projectId, folderPath, rev, filePath) {
  const folder = requireAttachedFolder(projectId, folderPath);
  return gitGraphService.getGitGraphFileAtRevision(folder.path, rev, filePath);
}

async function projectGitGraphFileDiffBetween(projectId, folderPath, fromRev, toRevOrNull, filePath) {
  const folder = requireAttachedFolder(projectId, folderPath);
  return gitGraphService.getGitGraphFileDiffBetween(folder.path, fromRev, toRevOrNull, filePath);
}

module.exports = {
  agentInstructions, writeAgentInstructions, addInstructionsReference,
  init,
  projectsRoot, slugify, uniqueSlug, defaultBrief,
  createProject, updateProject, deleteProject, attachFolder, detachFolder,
  folderGitStatus, folderGitInfo, projectGitInfo, projectGitDiff,
  projectGitGraph, projectGitGraphCommitDetail, projectGitGraphCompareDetail,
  projectGitGraphFileAtRevision, projectGitGraphFileDiffBetween,
  syncProjectBrief, syncAllProjectBriefs, saveBrief, createProjectFile, addProjectFiles, listAddedFiles, listRecentProjectFiles,
  launchContext, launchProjectId, mergeAddDirs, worktreeParentFor, detachRefusal,
  workdirDetachError, recordWorkdirSessions, catchUpWorkdirSessions, assignSessions, sessionCandidates,
  PROJECT_FILES, ADDED_FILES_DIR, notesPath, readNote, saveNote, notesDetachError,
  readProjectPlan, setPlanItem, appendPlanItem, recordPlanLink, adoptPlan,
  initPlanWatch, refreshPlanWatchers, stopPlanWatchers,
  listTemplates, templatesRoot, renderTemplateText, editPlanItem,
  listEnvFiles, defaultEnvSelection, copyEnvFiles,
  notesFolderPreview, setNotesFolder,
  registerWorktreeFolder, moveFolderPath, realOrResolved, isInside,
  createTrack, updateTrack, deleteTrack,
  listSchedules, createSchedule, updateSchedule, deleteSchedule, resolveScheduleLaunch, resolveScheduleContext,
  dueSchedules, missedSchedules, recordScheduleRun, importLegacySchedules, schedulePausedReason,
  assignSession, recordLaunchAssignment,
  projectForCwd, buildProjectTree,
};
