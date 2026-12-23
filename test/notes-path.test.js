const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const { noteRelativePath, notesPath, NOTE_FILES } = require('../public/notes-path');
const projects = require('../projects');

const read = (file) => fs.readFileSync(path.join(__dirname, '../public', file), 'utf8').replace(/\r\n/g, '\n');

const WIN = 'C:\\Users\\me\\code\\app';
const separate = { id: 'p1', root: WIN, storage: 'separate', notesDir: null };
const inRepo = { id: 'p2', root: WIN, storage: 'repo', notesDir: 'docs/switchboard' };

test('a separate project keeps its notes at the root', () => {
  for (const name of NOTE_FILES) {
    assert.equal(noteRelativePath(separate, name), name);
    assert.equal(notesPath(separate, name), `${WIN}/${name}`);
    assert.equal(projects.notesPath(separate, name), path.join(WIN, name));
  }
  // A row from before the columns existed, and a stray notesDir, both mean the root.
  assert.equal(noteRelativePath({ root: WIN }, 'plan.md'), 'plan.md');
  assert.equal(noteRelativePath({ ...separate, notesDir: 'docs' }, 'plan.md'), 'plan.md');
});

test('a repo project resolves notes under notesDir with the separator of its root', () => {
  for (const name of NOTE_FILES) {
    assert.equal(noteRelativePath(inRepo, name), `docs\\switchboard\\${name}`);
    assert.equal(projects.notesPath(inRepo, name), path.join(WIN, 'docs', 'switchboard', name));
  }
  assert.equal(noteRelativePath({ ...inRepo, notesDir: '.\\docs\\switchboard\\' }, 'todos.md'), 'docs\\switchboard\\todos.md');
  assert.equal(noteRelativePath({ ...inRepo, root: '/home/me/app' }, 'todos.md'), 'docs/switchboard/todos.md');
});

test('the brief files are not notes and stay at the root', () => {
  for (const name of ['CLAUDE.md', 'AGENTS.md']) {
    assert.equal(noteRelativePath(inRepo, name), name);
    assert.equal(notesPath(inRepo, name), `${WIN}/${name}`);
  }
});

// The page's side, run the way index.html loads it: classic scripts sharing globals.
function loadPage(project) {
  const calls = { read: [], create: [], saved: [], tabs: [] };
  const existing = new Set();
  const state = { expanded: new Set(), selected: null, cache: new Map() };
  const context = vm.createContext({
    Map, Set, Date, Promise,
    projectsUi: { files: new Map() },
    projectViewer: { style: {}, querySelector: () => ({}), querySelectorAll: () => [] },
    projectEditor: null,
    PROJECT_OWN_FILES: [...NOTE_FILES],
    filesState: () => state,
    setProjectTab: (_p, tab) => calls.tabs.push(tab),
    showProjectOverview: () => {},
    renderOverview: () => {},
    selectedProject: () => project,
    findTreeProject: () => project,
    renderPlanMeta: () => {},
    isBriefFile: (rel) => rel === 'CLAUDE.md' || rel === 'AGENTS.md',
    ensureProjectEditor: () => ({ projectId: null, rel: null, host: {}, panel: { open: () => {} } }),
    window: { api: {
      readMemory: async (filePath) => { calls.read.push(filePath); return 'text'; },
      readProjectFile: async (_root, rel) => (existing.has(rel) ? { ok: true, content: '' } : { ok: false }),
      createProjectFile: async (_id, name) => { calls.create.push(name); existing.add(noteRelativePath(project, name)); return { ok: true }; },
      saveFileForPanel: async (filePath) => { calls.saved.push(filePath); return { ok: true }; },
    } },
  });
  context.window.window = context.window;
  vm.runInContext(read('notes-path.js').replace("typeof window !== 'undefined' ? window : globalThis", 'globalThis'), context);
  const source = read('projects-view.js');
  const between = (start, end) => {
    const from = source.indexOf(start), to = source.indexOf(end);
    assert.ok(from >= 0 && to > from, `markers ${start} … ${end}`);
    return source.slice(from, to);
  };
  vm.runInContext([
    between('function fileKey(', '// parsePlan and parseTodos come from'),
    between('function openProjectFileInEditor(', 'function phasePrompt('),
    between('async function saveProjectEditorFile(', 'async function listProjectDir('),
  ].join('\n'), context);
  return { context, calls, state };
}

test('the page reads, opens, creates and caches a repo project\'s notes in notesDir', async () => {
  const { context, calls, state } = loadPage(inRepo);

  await context.loadProjectFiles(inRepo);
  assert.deepEqual(calls.read.sort(), [
    `${WIN}/CLAUDE.md`,
    `${WIN}/docs\\switchboard\\plan-tracker.md`,
    `${WIN}/docs\\switchboard\\plan.md`,
    `${WIN}/docs\\switchboard\\todos.md`,
  ]);

  context.openProjectFileInEditor(inRepo, 'plan.md');
  assert.equal(state.selected, 'docs\\switchboard\\plan.md');
  assert.deepEqual([...state.expanded], ['docs', 'docs\\switchboard']);

  // A recent file is already a path: a root plan.md is not the project's plan.
  context.openProjectPathInEditor(inRepo, 'plan.md');
  assert.equal(state.selected, 'plan.md');

  context.document = {};
  await context.openFileInProjectEditor(inRepo, 'docs\\switchboard\\todos.md');
  assert.deepEqual(calls.create, ['todos.md']);
});

test('saving an open note refreshes the cache entry its cards read', async () => {
  for (const project of [separate, inRepo]) {
    const { context } = loadPage(project);
    const rel = noteRelativePath(project, 'plan.md');
    vm.runInContext(`var projectEditor = { projectId: '${project.id}', rel: ${JSON.stringify(rel)} };`, context);
    await context.saveProjectEditorFile(`${WIN}/${rel}`, 'new text');
    assert.equal(context.fileContent(project, 'plan.md'), 'new text');
  }
});
