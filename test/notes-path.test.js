const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const { noteDir, noteEntry, notesPath, NOTE_FILES } = require('../public/notes-path');
const projects = require('../projects');

const read = (file) => fs.readFileSync(path.join(__dirname, '../public', file), 'utf8').replace(/\r\n/g, '\n');

const WIN = 'C:\\Users\\me\\code\\app';
const REPO_NOTES = 'C:\\Users\\me\\repo\\docs\\switchboard';
const separate = { id: 'p1', root: WIN, notesDir: null };
const inRepo = { id: 'p2', root: WIN, notesDir: REPO_NOTES };
const OUTSIDE = ['plan.md', 'plan-tracker.md', 'todos.md'];

test('without notesDir every note is at the root', () => {
  for (const project of [separate, { id: 'old', root: WIN }]) {
    for (const name of NOTE_FILES) {
      assert.equal(noteDir(project, name), null);
      assert.equal(noteEntry(project, name), name);
      assert.equal(notesPath(project, name), `${WIN}/${name}`);
      assert.equal(projects.notesPath(project, name), path.join(WIN, name));
    }
  }
});

test('plan, tracker and todos follow notesDir', () => {
  for (const name of OUTSIDE) {
    assert.equal(noteEntry(inRepo, name), `${REPO_NOTES}\\${name}`);
    assert.equal(notesPath(inRepo, name), `${REPO_NOTES}\\${name}`);
    assert.equal(projects.notesPath(inRepo, name), path.join(REPO_NOTES, name));
  }
  assert.equal(noteEntry({ root: '/home/me/x', notesDir: '/home/me/app/docs/switchboard' }, 'todos.md'), '/home/me/app/docs/switchboard/todos.md');
});

test('memory and the brief files stay at the root', () => {
  for (const name of ['memory.md', 'CLAUDE.md', 'AGENTS.md']) {
    assert.equal(noteEntry(inRepo, name), name);
    assert.equal(notesPath(inRepo, name), `${WIN}/${name}`);
    assert.equal(projects.notesPath(inRepo, name), path.join(WIN, name));
  }
});

// The page's side, run the way index.html loads it: classic scripts sharing globals.
function loadPage(project, { realPanel = false } = {}) {
  const calls = { read: [], note: [], create: [], saved: [], savedNotes: [], opened: [], tabs: [], confirms: [], alerts: [], relocated: [] };
  // What the user answers to the next confirmation.
  const answers = { confirm: false };
  const disk = new Map();
  const editor = { projectId: null, rel: null, loaded: null, host: {}, panel: {
    filePath: '', buffer: '',
    open(_title, filePath, content) { this.filePath = filePath; this.buffer = content; calls.opened.push(filePath); },
    getContent() { return this.buffer; },
    async relocate(_title, filePath) { this.filePath = filePath; calls.relocated.push(filePath); },
    destroy() { this.filePath = ''; this.buffer = ''; },
  } };
  const host = { isConnected: true, innerHTML: '', replaceChildren() { this.innerHTML = ''; } };
  const body = { classList: { add() {} }, set innerHTML(_html) { host.innerHTML = ''; }, querySelector: () => ({}) };
  const existing = new Set();
  const state = { expanded: new Set(), selected: null, cache: new Map() };
  const context = vm.createContext({
    Map, Set, Date, Promise,
    projectsUi: { files: new Map() },
    projectViewer: { style: {}, querySelector: () => host, querySelectorAll: () => [] },
    confirm: (message) => { calls.confirms.push(message); return answers.confirm; },
    alert: (message) => calls.alerts.push(message),
    PICONS: { open: () => '', refresh: () => '' },
    bindFilesDivider: () => {},
    renderFileTree: async () => {},
    fileKey: undefined,
    projectEditor: null,
    escapeHtml: (value) => value,
    escapeAttr: (value) => value,
    PROJECT_OWN_FILES: [...NOTE_FILES],
    filesState: () => state,
    setProjectTab: (_p, tab) => calls.tabs.push(tab),
    showProjectOverview: () => {},
    renderOverview: () => {},
    selectedProject: () => project,
    findTreeProject: () => project,
    renderPlanMeta: () => {},
    isBriefFile: (rel) => rel === 'CLAUDE.md' || rel === 'AGENTS.md',
    ensureProjectEditor: () => (context.projectEditor = editor),
    window: { api: {
      readMemory: async (filePath) => { calls.read.push(filePath); return 'text'; },
      readProjectFile: async (_root, rel) => (existing.has(rel) ? { ok: true, content: '' } : { ok: false }),
      // The repository holds its notes unless a test says otherwise.
      previewNotesFolder: async () => ({ ok: true, files: [{ name: 'plan.md', state: 'kept' }] }),
      createProjectFile: async (_id, name) => { calls.create.push(name); existing.add(noteEntry(project, name)); return { ok: true }; },
      readProjectNote: async (_id, name) => {
        calls.note.push(name);
        const filePath = noteEntry(project, name);
        if (project.missing) return { ok: false, error: project.missing, code: 'NOTES_UNAVAILABLE' };
        return disk.has(name) || existing.has(filePath) ? { ok: true, filePath, content: disk.get(name) || '' } : { ok: false, code: 'ENOENT' };
      },
      // main's compare-and-write, on the in-memory disk.
      saveProjectNote: async (_id, name, content, loaded) => {
        calls.savedNotes.push(name);
        const current = disk.has(name) ? disk.get(name) : null;
        if (loaded !== undefined && current !== loaded && current !== content) {
          return { ok: false, code: 'NOTE_CONFLICT', disk: current, error: `${name} changed` };
        }
        disk.set(name, content);
        return { ok: true };
      },
      saveFileForPanel: async (filePath) => { calls.saved.push(filePath); return { ok: true }; },
    } },
  });
  context.window.window = context.window;
  vm.runInContext(read('notes-path.js').replace("typeof window !== 'undefined' ? window : globalThis", 'globalThis'), context);
  vm.runInContext(read('project-notes-state-view.js').replace("typeof window !== 'undefined' ? window : globalThis", 'globalThis'), context);
  const source = read('projects-view.js');
  const between = (start, end) => {
    const from = source.indexOf(start), to = source.indexOf(end);
    assert.ok(from >= 0 && to > from, `markers ${start} … ${end}`);
    return source.slice(from, to);
  };
  vm.runInContext([
    between('function fileKey(', '// parsePlan and parseTodos come from'),
    between('async function appendTodo(', '/** Open one of the project'),
    between('function openProjectFileInEditor(', 'function phasePrompt('),
    between('async function saveProjectEditorFile(', 'async function listProjectDir('),
    between('async function renderFilesTab(', '/** True when plan.md holds'),
    between('function notesUnavailableHtml(', '/** Show a "Saved" mark'),
  ].join('\n'), context);
  const restore = () => context.renderFilesTab(project, body);
  if (realPanel) withRealPanel(context, between('function ensureProjectEditor()', 'function isBriefFile('));
  return { context, calls, state, disk, editor, host, restore, answers };
}

/** The real ViewerPanel and the page's own way of building the project editor. */
function withRealPanel(context, ensureSource) {
  const element = () => ({
    style: {}, children: [], classList: { add() {}, remove() {}, toggle() {} },
    addEventListener() {}, setAttribute() {}, appendChild() {}, insertBefore() {}, replaceChildren() {},
  });
  const toolbar = { setTitle() {}, setPath() {}, setWrapMode() {}, setPreviewMode() {}, flashSave() {} };
  for (const key of ['el', 'previewBtn', 'wrapBtn', 'saveBtn', 'gotoLineBtn', 'copyContentBtn']) toolbar[key] = element();
  Object.assign(context, { document: { createElement: element }, localStorage: { getItem: () => null }, setTimeout });
  Object.assign(context.window, {
    createViewerToolbar: () => toolbar,
    createEditableViewer: (_el, text) => {
      const lf = (value) => value.replace(/\r\n/g, '\n');
      let content = lf(text);
      return {
        state: { doc: { toString: () => content, get length() { return content.length; } } },
        dispatch({ changes }) { if (changes) content = lf(changes.insert); },
        destroy() {},
      };
    },
  });
  vm.runInContext(read('viewer-panel.js'), context);
  vm.runInContext(ensureSource, context);
}

test('the page reads, opens, creates and caches a repo project\'s notes in notesDir', async () => {
  const project = { ...inRepo };
  const { context, calls, state } = loadPage(project);

  await context.loadProjectFiles(project);
  assert.deepEqual(calls.read, [`${WIN}/CLAUDE.md`]);
  assert.deepEqual(calls.note.sort(), ['plan-tracker.md', 'plan.md', 'todos.md']);

  context.openProjectFileInEditor(project, 'plan.md');
  assert.equal(state.selected, `${REPO_NOTES}\\plan.md`);
  assert.equal(state.expanded.size, 0, 'nothing of the project tree holds it');

  // A recent file is a path in the project folder: a root plan.md is not the plan.
  context.openProjectPathInEditor(project, 'plan.md');
  assert.equal(state.selected, 'plan.md');
  assert.equal(context.noteNameOf(project, 'plan.md'), undefined);

  context.document = {};
  context.openProjectFileInEditor(project, 'todos.md');
  await context.openFileInProjectEditor(project, `${REPO_NOTES}\\todos.md`);
  assert.deepEqual(calls.create, ['todos.md']);
});

test('saving goes by note name outside the root, and refreshes the cache entry', async () => {
  for (const project of [separate, inRepo]) {
    const { context, calls } = loadPage(project);
    const rel = noteEntry(project, 'plan.md');
    vm.runInContext(`var projectEditor = { projectId: '${project.id}', rel: ${JSON.stringify(rel)} };`, context);
    await context.saveProjectEditorFile(project === separate ? `${WIN}/${rel}` : rel, 'new text');
    assert.equal(context.fileContent(project, 'plan.md'), 'new text');
    assert.deepEqual(calls.savedNotes, project === separate ? [] : ['plan.md']);
    assert.equal(calls.saved.length, project === separate ? 1 : 0);
  }
});

test('a note changed by a checkout is shown again, unsaved edits are kept', async () => {
  const project = { ...inRepo };
  const { context, disk, editor } = loadPage(project);
  const rel = noteEntry(project, 'plan.md');
  disk.set('plan.md', 'main\r\n');
  context.projectEditor = Object.assign(editor, { projectId: project.id, rel, loaded: 'main\r\n' });
  editor.panel.buffer = 'main\n';

  disk.set('plan.md', 'branch\n');
  await context.refreshEditorNote(project);
  assert.equal(editor.panel.buffer, 'branch\n');

  editor.panel.buffer = 'typing';
  disk.set('plan.md', 'main again\n');
  await context.refreshEditorNote(project);
  assert.equal(editor.panel.buffer, 'typing');
});

test('missing notes are reported to the cards', async () => {
  const project = { ...inRepo, missing: 'Notes not found: gone' };
  const { context } = loadPage(project);
  await context.loadProjectFiles(project);
  assert.equal(project.notesError, 'Notes not found: gone');
  assert.equal(context.fileContent(project, 'plan.md'), '');
});

test('restoring the Files tab never writes back a repository note that a checkout removed', async () => {
  const project = { ...inRepo };
  const { context, calls, state, host, restore, disk } = loadPage(project);
  disk.set('plan.md', 'from the branch\n');
  context.openProjectFileInEditor(project, 'plan.md');
  await restore();

  // Another file takes the editor, then a branch without the notes is checked out.
  context.projectEditor = null;
  context.ensureProjectEditor().projectId = 'other';
  disk.clear();
  await restore();
  assert.deepEqual(calls.create, []);
  assert.match(host.innerHTML, /plan\.md does not exist in/);
  assert.equal(state.selected, `${REPO_NOTES}\\plan.md`, 'it comes back with the branch');

  // Opening it from a card is the user asking for it.
  context.openProjectFileInEditor(project, 'plan.md');
  await restore();
  assert.deepEqual(calls.create, ['plan.md']);
  await restore();
  assert.deepEqual(calls.create, ['plan.md'], 'one request creates once');
});

test('saving over a repository note that changed asks first and keeps the text when declined', async () => {
  const project = { ...inRepo };
  const { context, calls, disk, editor, answers } = loadPage(project);
  const rel = noteEntry(project, 'plan.md');
  disk.set('plan.md', 'checked out\n');
  context.projectEditor = Object.assign(editor, { projectId: project.id, rel, loaded: 'opened\n' });
  editor.panel.buffer = 'typed\n';

  assert.deepEqual({ ...await context.saveProjectEditorFile(rel, 'typed\n') }, { ok: false });
  assert.equal(disk.get('plan.md'), 'checked out\n');
  assert.equal(editor.panel.buffer, 'typed\n');
  assert.equal(editor.loaded, 'opened\n');
  assert.equal(calls.confirms.length, 1);
  assert.deepEqual(calls.alerts, []);

  answers.confirm = true;
  assert.deepEqual({ ...await context.saveProjectEditorFile(rel, 'typed\n') }, { ok: true });
  assert.equal(disk.get('plan.md'), 'typed\n');
  assert.equal(editor.loaded, 'typed\n');

  // Nothing moved since: no question.
  assert.deepEqual({ ...await context.saveProjectEditorFile(rel, 'again\n') }, { ok: true });
  assert.equal(calls.confirms.length, 2);
});

test('the panel\'s reload from disk keeps unsaved edits of a repository note, and only of those', async () => {
  for (const shared of [true, false]) {
    const project = shared ? { ...inRepo } : { ...separate };
    const { context, disk } = loadPage(project, { realPanel: true });
    let onDisk = 'first\r\n';
    disk.set('plan.md', onDisk);
    context.window.api.readProjectNote = async () => ({ ok: true, filePath: noteEntry(project, 'plan.md'), content: onDisk });
    context.window.api.readProjectFile = async () => ({ ok: true, content: onDisk });
    context.window.api.readFileForPanel = async () => ({ ok: true, content: onDisk });
    await context.openFileInProjectEditor(project, noteEntry(project, 'plan.md'));
    const { panel } = context.ensureProjectEditor();
    assert.equal(panel.getContent(), 'first\n');

    onDisk = 'second\n';
    await panel._reloadFromDisk();
    assert.equal(panel.getContent(), 'second\n', 'a clean buffer follows the disk');

    panel.editorView.dispatch({ changes: { insert: 'typed\n' } });
    onDisk = 'third\n';
    await panel._reloadFromDisk();
    // A root note behaves as every other file always has.
    assert.equal(panel.getContent(), shared ? 'typed\n' : 'third\n');
  }
});

test('the open note and its unsaved text follow the notes folder when it moves', async () => {
  const project = { ...inRepo };
  const { context, calls, state, editor, disk, restore } = loadPage(project);
  disk.set('plan.md', 'plan\n');
  context.openProjectFileInEditor(project, 'plan.md');
  await restore();
  editor.panel.buffer = 'unsaved';

  project.notesDir = 'D:\\moved\\docs\\switchboard';
  const moved = `${project.notesDir}\\plan.md`;
  await restore();
  assert.equal(state.selected, moved);
  assert.equal(editor.rel, moved);
  assert.deepEqual(calls.relocated, [moved]);
  assert.equal(editor.panel.buffer, 'unsaved');
  assert.deepEqual(calls.create, []);

  // Saving reaches the note by name, not the old path.
  assert.deepEqual({ ...await context.saveProjectEditorFile(moved, 'unsaved') }, { ok: true });
  assert.deepEqual(calls.saved, []);
  assert.equal(disk.get('plan.md'), 'unsaved');
});

test('a save right after the move does not use the old path', async () => {
  const project = { ...inRepo };
  const { context, calls, editor, disk, restore } = loadPage(project);
  disk.set('plan.md', 'plan\n');
  context.openProjectFileInEditor(project, 'plan.md');
  await restore();
  const old = editor.rel;
  project.notesDir = 'D:\\moved\\docs\\switchboard';
  assert.deepEqual({ ...await context.saveProjectEditorFile(old, 'edited') }, { ok: true });
  assert.deepEqual(calls.saved, []);
  assert.deepEqual(calls.savedNotes, ['plan.md']);
});

test('the editor follows a change between the project folder and a repository', async () => {
  const project = { ...separate, id: 'p2' };
  const { context, calls, state, editor, disk, restore } = loadPage(project);
  context.window.api.readProjectFile = async () => ({ ok: true, content: 'root plan\n' });
  disk.set('plan.md', 'repo plan\n');
  context.openProjectFileInEditor(project, 'plan.md');
  await restore();
  assert.equal(editor.panel.buffer, 'root plan\n');

  project.notesDir = REPO_NOTES;
  await restore();
  assert.equal(state.selected, `${REPO_NOTES}\\plan.md`);
  assert.equal(editor.rel, state.selected);
  assert.equal(editor.panel.buffer, 'repo plan\n', 'the new file is read, not the old buffer moved');
  assert.deepEqual(calls.relocated, []);

  project.notesDir = null;
  await restore();
  assert.equal(editor.rel, null, 'nothing still points at the repository file');
  assert.equal(state.selected, null);
  assert.deepEqual(calls.create, [], 'going back writes nothing');
});

test('unsaved text survives a change between root and repository, and is not written without asking', async () => {
  for (const toRepo of [true, false]) {
    const project = { ...(toRepo ? separate : inRepo), id: 'p2' };
    const { context, calls, state, editor, disk, restore, answers } = loadPage(project);
    context.window.api.readProjectFile = async () => ({ ok: true, content: 'first\n' });
    disk.set('plan.md', 'first\n');
    context.openProjectFileInEditor(project, 'plan.md');
    await restore();
    editor.panel.buffer = 'typed\n';

    project.notesDir = toRepo ? REPO_NOTES : null;
    disk.set('plan.md', 'other\n');
    await restore();
    const moved = noteEntry(project, 'plan.md');
    assert.equal(editor.rel, moved);
    assert.equal(editor.panel.buffer, 'typed\n');
    // Main resolves what it is given: an absolute path, in the new place.
    const target = toRepo ? moved : `${WIN}/plan.md`;
    assert.deepEqual(calls.relocated, [target]);
    assert.equal(state.selected, moved, 'the kept text stays on screen');

    // The next click on the file finds the text, not the disk's.
    const opened = calls.opened.length;
    context.openProjectFileInEditor(project, 'plan.md');
    await restore();
    assert.equal(calls.opened.length, opened);
    assert.equal(editor.panel.buffer, 'typed\n');

    assert.deepEqual({ ...await context.saveProjectEditorFile(target, 'typed\n') }, { ok: false });
    assert.equal(calls.confirms.length, 1);
    assert.deepEqual(calls.saved, []);
    assert.equal(disk.get('plan.md'), 'other\n');
    answers.confirm = true;
    assert.deepEqual({ ...await context.saveProjectEditorFile(target, 'typed\n') }, { ok: true });
    assert.deepEqual(calls.saved, toRepo ? [] : [target]);
    if (toRepo) assert.equal(disk.get('plan.md'), 'typed\n');
  }
});

test('after a change of folder nothing keeps the old files, except unsaved text of a moved repository', async () => {
  const project = { ...inRepo };
  const { context, calls, state, editor, disk, restore } = loadPage(project);
  disk.set('plan.md', 'plan\n');
  context.openProjectFileInEditor(project, 'plan.md');
  await context.loadProjectFiles(project);
  await restore();
  assert.equal(context.unsavedNotesText(project), null);
  editor.panel.buffer = 'typed\n';
  assert.deepEqual({ ...context.unsavedNotesText(project) }, { name: 'plan.md', isNote: true });

  context.settleNotesChange(project.id, { keepText: true });
  assert.equal(context.fileContent(project, 'plan.md'), null, 'the cache is dropped');
  assert.equal(editor.panel.buffer, 'typed\n');
  project.notesDir = 'D:\\moved\\docs\\switchboard';
  await restore();
  assert.equal(editor.rel, `${project.notesDir}\\plan.md`);
  assert.equal(editor.panel.buffer, 'typed\n');

  context.settleNotesChange(project.id, { notesDir: null });
  assert.equal(editor.rel, null);
  assert.equal(editor.panel.buffer, '');
  assert.equal(state.selected, null);
  project.notesDir = null;
  await restore();
  assert.deepEqual(calls.create, []);
});

test('an unavailable note is reported whichever read finishes last, and stays while cached', async () => {
  const project = { ...inRepo };
  const { context } = loadPage(project);
  context.window.api.readProjectNote = async (_id, name) => (name === 'plan.md'
    ? { ok: false, code: 'NOTES_UNAVAILABLE', error: 'Notes not found: plan.md is not a regular file' }
    : { ok: true, content: '' });
  await context.loadProjectFiles(project);
  assert.match(project.notesError, /not a regular file/);
  project.notesError = null;
  await context.loadProjectFiles(project);
  assert.match(project.notesError, /not a regular file/);
});

test('a repository without docs/switchboard is said so, and adding there is confirmed', async () => {
  const project = { ...inRepo };
  const { context, calls, answers } = loadPage(project);
  let present = false;
  const appended = [];
  context.window.api.previewNotesFolder = async (spec) => {
    assert.equal(spec.folder, 'C:\\Users\\me\\repo');
    return { ok: true, files: [{ name: 'plan.md', state: present ? 'kept' : 'later' }] };
  };
  context.window.api.appendPlanItem = async (...args) => { appended.push(args); return { ok: true }; };
  await context.loadProjectFiles(project);
  assert.equal(context.notesAbsent(project), true);

  assert.equal(await context.appendTodo(project, 'x'), false);
  assert.match(calls.confirms[0], /another branch/);
  assert.deepEqual(appended, []);
  answers.confirm = true;
  assert.equal(await context.appendTodo(project, 'x'), true);
  assert.equal(appended.length, 1);

  present = true;
  await context.loadProjectFiles(project, { force: true });
  assert.equal(context.notesAbsent(project), false);

  project.notesError = 'Notes not found: gone';
  assert.equal(await context.appendTodo(project, 'y'), false);
  assert.equal(appended.length, 1);
  assert.deepEqual(calls.alerts, ['Notes not found: gone']);
});

test('re-rendering keeps unsaved text when main spells the file path its own way', async () => {
  const project = { ...separate };
  const { context, editor, restore } = loadPage(project);
  context.window.api.readProjectFile = async () => ({ ok: true, content: 'root plan\n', filePath: `${WIN}\\plan.md` });
  context.openProjectFileInEditor(project, 'plan.md');
  await restore();
  editor.panel.buffer = 'typed\n';
  await restore();
  assert.equal(editor.panel.buffer, 'typed\n');
});

test('adding to a repository whose notes could not be checked is confirmed', async () => {
  for (const look of [async () => ({ ok: false, error: 'x' }), async () => ({ error: 'ipc' }), async () => { throw new Error('gone'); }]) {
    const { context, calls, answers } = loadPage({ ...inRepo });
    assert.equal(await context.confirmNotesAdd(inRepo, { look }), false);
    assert.match(calls.confirms[0], /Could not check/);
    answers.confirm = true;
    assert.equal(await context.confirmNotesAdd(inRepo, { look }), true);
    calls.confirms.length = 0;
    assert.equal(await context.confirmNotesAdd(separate, { look }), true);
    assert.deepEqual(calls.confirms, []);
  }
});

test('unsaved text kept back in the project folder can be saved where the note does not exist yet', async () => {
  const project = { ...inRepo };
  const { context, calls, editor, disk, restore, answers } = loadPage(project);
  const root = new Map();
  context.window.api.createProjectFile = async (_id, name, content) => {
    if (root.has(name)) return { ok: true, created: false };
    root.set(name, content);
    return { ok: true, created: true };
  };
  context.window.api.saveFileForPanel = async (filePath, content) => {
    if (!root.has('plan.md')) return { ok: false, error: 'File does not exist' };
    root.set('plan.md', content);
    calls.saved.push(filePath);
    return { ok: true };
  };
  disk.set('plan.md', 'repo\n');
  context.openProjectFileInEditor(project, 'plan.md');
  await restore();
  editor.panel.buffer = 'typed\n';
  project.notesDir = null;
  await restore();
  answers.confirm = true;
  assert.deepEqual({ ...await context.saveProjectEditorFile(editor.panel.filePath, 'typed\n') }, { ok: true });
  assert.equal(root.get('plan.md'), 'typed\n');
  assert.deepEqual(calls.alerts, []);
  assert.deepEqual({ ...await context.saveProjectEditorFile(editor.panel.filePath, 'more\n') }, { ok: true });
  assert.equal(root.get('plan.md'), 'more\n');
});
