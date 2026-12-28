// project-instructions.js — the rules for keeping the plan, its tracker and
// the todos, and the docs/switchboard/instructions.md that carries them to
// agents working from a plain clone of the repository.
//
// trackingRules() is the only description of those rules. It feeds the brief of
// a project whose notes are at its root, and instructions.md. instructions.md
// is shared content: it is only written when the project is created (and then
// only if absent) or when the user asks for it, never by a sync.

const fs = require('fs');
const path = require('path');
const { noteDir } = require('./public/notes-path');
const projectNotes = require('./project-notes');

const INSTRUCTIONS_FILE = 'instructions.md';
// A guidance file is a few pages; anything larger under its name is not one.
const MAX_BYTES = 1024 * 1024;

/**
 * The rules, naming the three files as given. `writing` and `reading` are apart
 * so the local brief can put its own memory rule between them.
 */
function trackingRules({ plan, tracker, todos, progressNote }) {
  return {
    writing: `- When the user asks for a plan, write it to ${plan} in whatever form fits the work.
- Whenever you write or change a plan, also keep ${tracker} up to date: one
  "## Phase N: title" heading per phase, each with "- [ ]" checkbox items under it.
  Tick an item when it is finished and the heading's own checkbox when the whole
  phase is done. ${progressNote}
- Keep follow-ups and ideas in ${todos} as "- [ ]" checkbox lines. When asked to
  add a todo, append it there. Tick a todo when it is done. Work that is already
  a phase or an item in the tracker does not belong in the todos as well.
`,
    reading: `- Read ${plan}, ${tracker} or ${todos} only when the user brings up the plan or
  the todos. Not at the start of a session, and not again before each task.
  What you have already read stays current until you change it.
- These files may not exist yet. Create them when you first need them.
`,
  };
}

/** The working rules of a project's local brief. */
function briefRules(project) {
  const file = (name) => path.join(noteDir(project, name) || project.root, name);
  const plan = file('plan.md');
  const tracker = file('plan-tracker.md');
  const todos = file('todos.md');
  const memory = file('memory.md');
  if (project.notesDir) {
    const instructions = path.join(project.notesDir, INSTRUCTIONS_FILE);
    const place = project.workdir
      ? `- The work happens in ${project.workdir}, the working directory. ${project.root}
  holds this project's local notes: keep notes and drafts there, not in the working
  directory or the attached folders.`
      : '- This folder is the project. Keep notes and drafts here, not in the attached folders.';
    return `## Working rules
${place}
  The plan, its tracker and the todos are the exception: they are kept in a repository.
- Plan: ${plan}
- Tracker: ${tracker}
- Todos: ${todos}
- When the user brings up the plan or the todos, or before you read or change any of
  those three files, read ${instructions} and follow it.
  If it is missing, tell the user instead of inventing a format.
- Use these absolute paths, even when the folder you work in (a worktree for
  instance) holds its own copy of these files.
- Anything you want to remember across sessions goes in ${memory}.
  Create it when you first need it.
`;
  }
  const rules = trackingRules({ plan, tracker, todos, progressNote: 'Switchboard reads this file to show progress.' });
  const place = project.workdir
    ? `- The work happens in ${project.workdir}, the working directory. ${project.root}
  holds this project's local notes: keep plans, notes and drafts there, not in the
  working directory or the attached folders.`
    : '- This folder is the project. Keep plans, notes and drafts here, not in the attached folders.';
  return `## Working rules
${place}
${rules.writing}- Anything you want to remember across sessions goes in ${memory}.
${rules.reading}`;
}

/** The text of instructions.md: relative names only, nothing about this machine. */
function instructionsText() {
  const plan = '`plan.md`';
  const tracker = '`plan-tracker.md`';
  const todos = '`todos.md`';
  const rules = trackingRules({ plan, tracker, todos, progressNote: 'Progress is read from this file.' });
  return `# Plan and todo tracking

This folder, \`docs/switchboard/\`, holds the plan, progress checklist and todos of
this repository. These instructions are for any coding agent and for people.
The files named below are in the same folder as this one.

## Files
- ${plan}: the plan, in whatever form fits the work.
- ${tracker}: the progress checklist of that plan, in the format below.
- ${todos}: follow-ups and ideas that are not part of the plan.

## Rules
${rules.writing}${rules.reading}
## Tracker format
\`\`\`
## [x] Phase 1: a finished phase
- [x] a finished item

## Phase 2: a phase still open
- [x] a finished item
- [ ] an open item
\`\`\`
Every level-2 heading (\`##\`) counts as a phase: use them for nothing else in
${tracker}. Mark a finished phase as \`## [x] Phase N: title\`.

## Sharing
- These files are shared with everyone who has the repository: never put secrets,
  credentials, personal data or paths from your own machine in them.
- Do not commit or push them on your own: the user reviews and commits them.
`;
}

const lf = (text) => text.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');

/** The file's text, or null when there is none. Throws when it is oversized. */
function readOrNull(filePath) {
  try {
    if (fs.statSync(filePath).size > MAX_BYTES) throw new Error(`${filePath} is too large`);
    return fs.readFileSync(filePath, 'utf8');
  } catch (err) {
    if (err.code === 'ENOENT') return null;
    throw err;
  }
}

/**
 * instructions.md against what would be generated today:
 * { ok, state: 'missing' | 'current' | 'different', filePath, current, proposed }.
 */
function instructionsStatus(project, folders) {
  if (!project.notesDir) return { ok: false, error: 'This project keeps its notes in its own folder' };
  const file = projectNotes.resolveShared(project, folders, INSTRUCTIONS_FILE);
  if (file.error) return { ok: false, error: file.error };
  let current;
  try { current = readOrNull(file.filePath); } catch (err) { return { ok: false, error: err.message }; }
  const proposed = instructionsText();
  const state = current === null ? 'missing' : lf(current) === proposed ? 'current' : 'different';
  return { ok: true, state, filePath: file.filePath, current, proposed };
}

/**
 * Create or replace instructions.md, only while the disk still holds `seen`,
 * the text the user was shown (null: no file). Keeps the file's line endings.
 */
function writeInstructions(project, folders, seen) {
  const status = instructionsStatus(project, folders);
  if (!status.ok) return status;
  const { current, proposed, filePath } = status;
  const changed = { ok: false, code: 'CHANGED', error: `${INSTRUCTIONS_FILE} changed on disk since it was shown.` };
  if (current === null ? seen !== null : typeof seen !== 'string' || lf(seen) !== lf(current)) return changed;
  if (status.state === 'current') return { ok: true, filePath, written: false };
  if (current === null) {
    const prepared = projectNotes.prepareSharedWrite(project, folders, INSTRUCTIONS_FILE);
    if (prepared.error) return { ok: false, error: prepared.error };
  }
  const text = current?.includes('\r\n') ? proposed.replace(/\n/g, '\r\n') : proposed;
  // 'wx': a file that appeared since the check (a checkout) is kept.
  try { fs.writeFileSync(filePath, text, { encoding: 'utf8', flag: current === null ? 'wx' : 'w' }); } catch (err) {
    return err.code === 'EEXIST' ? changed : { ok: false, error: err.message };
  }
  return { ok: true, filePath, written: true };
}

/** For a new project: write instructions.md unless the repository has one. */
function createInstructionsIfMissing(project, folders) {
  const status = instructionsStatus(project, folders);
  if (!status.ok || status.state !== 'missing') return status;
  return writeInstructions(project, folders, null);
}

module.exports = {
  INSTRUCTIONS_FILE, MAX_BYTES, trackingRules, briefRules, instructionsText,
  instructionsStatus, writeInstructions, createInstructionsIfMissing,
};
