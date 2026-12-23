const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const view = require('../public/project-notes-view');

/** Just enough DOM for the preview, the reference box and the dialog. */
function fakeDocument() {
  const make = (tag) => {
    const found = new Map();
    return {
      tag, children: [], parent: null, dataset: {}, style: {}, textContent: '', value: '', listeners: {},
      setAttribute() {}, focus() {},
      addEventListener(type, fn) { this.listeners[type] = fn; },
      appendChild(child) { child.parent = this; this.children.push(child); return child; },
      append(...all) { all.forEach(c => this.appendChild(c)); },
      replaceChildren(...all) { this.children = []; this.append(...all); },
      remove() { if (this.parent) this.parent.children = this.parent.children.filter(c => c !== this); },
      // The dialog's markup is a string here: each selector gets its own element.
      querySelector(sel) { if (!found.has(sel)) found.set(sel, make(sel)); return found.get(sel); },
      querySelectorAll() { return []; },
    };
  };
  const listeners = {};
  return {
    body: make('body'), createElement: make, listeners, activeElement: null,
    addEventListener(type, fn) { listeners[type] = fn; },
    removeEventListener(type) { delete listeners[type]; },
    querySelector: () => null,
  };
}

const all = (el) => [el, ...el.children.flatMap(all)];
const texts = (el) => all(el).map(e => e.textContent).filter(Boolean);
const settle = () => new Promise(resolve => setImmediate(resolve));
const deferred = () => { let resolve; const promise = new Promise(r => { resolve = r; }); return { promise, resolve }; };

const referenceFiles = [{ name: 'AGENTS.md', action: 'append', added: '\nRead @docs/switchboard/instructions.md <b>\n', seen: 'a\n' }];
const okPreview = (notesDir, over = {}) => ({
  ok: true, notesDir, hasNotes: true,
  files: [{ name: 'plan.md', state: 'kept' }, { name: 'todos.md', state: 'later' }, { name: 'instructions.md', state: 'created' }],
  reference: { ok: true, done: false, files: referenceFiles },
  ...over,
});

test('only repositories attached in place are offered, after the project folder', () => {
  const options = view.notesFolderOptions([
    { path: 'C:\\w\\app', mode: 'in-place', git: { git: true } },
    { path: '/plain', mode: 'in-place', git: { git: false } },
    { path: '/wt', mode: 'worktree', git: { git: true } },
    { path: '/asking', mode: null, git: { git: true } },
    { path: '/checking', mode: 'in-place', git: null },
    { path: '/other/app', mode: 'in-place', git: { git: true } },
    { path: '/other/lib', mode: 'in-place', git: { git: true } },
  ]);
  assert.deepEqual(options.map(o => o.label), ['Project folder', 'C:\\w\\app', '/other/app', 'lib']);
  assert.equal(options[0].value, '');
});

test('the preview model names what happens to each file, or why it cannot be shown', () => {
  const spec = { folder: '/r' };
  assert.equal(view.notesPreviewModel({ spec, loading: true, result: null }).status, 'Checking the folder…');
  assert.equal(view.notesPreviewModel({ spec, loading: false, result: { ok: false, error: 'why' } }).error, 'why');
  assert.deepEqual(view.notesPreviewModel({ spec, loading: false, result: okPreview('/r/docs/switchboard') }).files.map(f => f.label),
    ['already there, kept as is', 'created when first needed', 'will be created']);
  assert.equal(view.referenceOfferModel(null).available, false);
  assert.match(view.referenceOfferModel({ ok: true, done: true, files: [{ name: 'AGENTS.md', action: 'done' }] }).detail, /Referenced in AGENTS\.md/);
  assert.equal(view.referenceOfferModel({ ok: false, error: 'no' }).detail, 'no');
});

test('an answer that arrives late is dropped, after a newer load as after clear()', async () => {
  const pending = [];
  const notes = view.createNotesPreview({ onChange: () => {}, fetch: () => { const d = deferred(); pending.push(d); return d.promise; } });
  const first = notes.load({ folder: '/a' });
  const second = notes.load({ folder: '/b' });
  pending[1].resolve(okPreview('/b/docs/switchboard'));
  pending[0].resolve(okPreview('/a/docs/switchboard'));
  await Promise.all([first, second]);
  assert.equal(notes.state.result.notesDir, '/b/docs/switchboard');
  const third = notes.load({ folder: '/c' });
  notes.clear();
  pending[2].resolve(okPreview('/c/docs/switchboard'));
  await third;
  assert.deepEqual(notes.state, { spec: null, loading: false, result: null });
});

test('an IPC exception without ok is an error, not a preview', async () => {
  const notes = view.createNotesPreview({ onChange: () => {}, fetch: async () => ({ error: 'boom' }) });
  await notes.load({ folder: '/a' });
  assert.deepEqual(notes.state.result, { ok: false, error: 'boom', code: undefined });
});

test('a reference that could not be added says so, with the files already modified', async () => {
  assert.equal(await view.addReferenceAfterCreate('p', [], async () => ({ ok: true })), null);
  assert.equal(await view.addReferenceAfterCreate('p', [], async () => ({ ok: false, error: 'EACCES', written: ['CLAUDE.md'] })),
    'The reference was not added: EACCES. Add it from Settings.\n\nAlready modified: CLAUDE.md');
  assert.equal(await view.addReferenceAfterCreate('p', [], async () => { throw new Error('gone.'); }),
    'The reference was not added: gone. Add it from Settings.');
});

/** The real showNewProjectDialog, on the fake DOM and a fake main process. */
async function openDialog(api = {}) {
  const source = fs.readFileSync(path.join(__dirname, '..', 'public', 'projects-view.js'), 'utf8');
  const calls = { preview: [], create: [], reference: [], alerts: [] };
  const document = fakeDocument();
  const window = {
    api: {
      getProjectsRoot: async () => '/home/Switchboard',
      getFolderGitStatus: async () => ({ git: true, branch: 'main' }),
      listEnvFiles: async () => null,
      previewNotesFolder: async (spec) => { calls.preview.push(spec); return okPreview(`${spec.folder}/docs/switchboard`); },
      createProject: async (spec) => { calls.create.push(spec); return { ok: true, project: { id: 'p1' }, errors: [], notesErrors: [] }; },
      addInstructionsReference: async (...args) => { calls.reference.push(args); return { ok: true }; },
      ...api,
    },
  };
  global.document = document;
  global.window = window;
  const context = vm.createContext({
    ...view, document, window, activeTab: 'sessions', projectsUi: {},
    PICONS: { plus: () => '', folder: () => '', branch: () => '' },
    escapeHtml: (s) => String(s), pathBasename: (p) => p.split('/').pop(), slugifyClient: (s) => s.toLowerCase(),
    setProjectTab() {}, saveProjectsUi() {}, loadProjects: async () => {}, showProjectOverview() {},
    alert: (message) => calls.alerts.push(message),
  });
  vm.runInContext(source.slice(source.indexOf('async function showNewProjectDialog(')), context);
  await context.showNewProjectDialog({ name: 'Demo', folders: [{ path: '/repo', mode: 'in-place' }, { path: '/lib', mode: 'in-place' }] });
  await settle();
  const dialog = document.body.children[0].children[0];
  const el = (sel) => dialog.querySelector(sel);
  const choose = async (value) => { el('#np-notes').value = value; el('#np-notes').onchange(); await settle(); };
  const tick = () => {
    const box = all(el('#np-notes-ref')).find(c => c.type === 'checkbox');
    box.checked = true;
    box.onchange();
  };
  const create = el('.add-project-add-btn');
  const pressEnter = () => { document.activeElement = el('#np-name'); document.listeners.keydown({ key: 'Enter' }); };
  el('#np-name').value = 'Demo';
  return { calls, document, el, choose, tick, create, pressEnter };
}

const cleanup = () => { delete global.document; delete global.window; };

test('creating with the notes in a repository sends the folder, then the reference as shown', async () => {
  try {
    const d = await openDialog();
    assert.deepEqual(d.el('#np-notes').children.map(o => o.value), ['', '/repo', '/lib']);
    assert.equal(d.el('#np-notes').value, '');
    await d.choose('/repo');
    assert.deepEqual(d.calls.preview.map(s => ({ ...s })), [{ folder: '/repo' }]);
    assert.ok(texts(d.el('#np-notes-preview')).includes('already there, kept as is'));
    assert.ok(texts(d.el('#np-notes-ref')).includes('Read @docs/switchboard/instructions.md <b>'), 'shown as text');
    assert.equal(all(d.el('#np-notes-ref')).find(c => c.type === 'checkbox').checked, false);
    d.tick();
    await d.create.onclick();
    assert.equal(d.calls.create[0].notesFolder, '/repo');
    assert.deepEqual(d.calls.reference, [['p1', referenceFiles]]);
    assert.deepEqual(d.calls.alerts, []);
    assert.equal(d.document.body.children.length, 0);
  } finally { cleanup(); }
});

test('by default, and with the box unticked, nothing about notes or references is sent', async () => {
  try {
    const d = await openDialog();
    await d.create.onclick();
    assert.equal('notesFolder' in d.calls.create[0], false);
    assert.deepEqual([d.calls.preview, d.calls.reference], [[], []]);
  } finally { cleanup(); }
});

test('a failed reference leaves the project created and says so', async () => {
  try {
    const d = await openDialog({ addInstructionsReference: async () => ({ ok: false, error: 'The guidance files changed since they were shown.' }) });
    await d.choose('/repo');
    d.tick();
    await d.create.onclick();
    assert.equal(d.document.body.children.length, 0);
    assert.deepEqual(d.calls.alerts, ['Project created.\n\nThe reference was not added: The guidance files changed since they were shown. Add it from Settings.']);
  } finally { cleanup(); }
});

test('Create is blocked while the folder is checked, and Enter does not get past it', async () => {
  const answer = deferred();
  try {
    const d = await openDialog({ previewNotesFolder: () => answer.promise });
    await d.choose('/repo');
    assert.equal(d.create.disabled, true);
    d.pressEnter();
    assert.equal(d.calls.create.length, 0);
    answer.resolve(okPreview('/repo/docs/switchboard'));
    await settle();
    assert.equal(d.create.disabled, false);
    d.pressEnter();
    await settle();
    assert.equal(d.calls.create.length, 1);
  } finally { cleanup(); }
});

test('a second Enter does not create twice, and a refusal gives the button back', async () => {
  const answers = [];
  try {
    const d = await openDialog({ createProject: () => { const a = deferred(); answers.push(a); return a.promise; } });
    d.pressEnter();
    d.pressEnter();
    d.create.onclick();
    assert.equal(answers.length, 1);
    assert.equal(d.create.disabled, true);
    answers[0].resolve({ error: 'Taken' });
    await settle();
    assert.equal(d.create.disabled, false);
    assert.equal(d.el('#np-error').textContent, 'Taken');
    d.pressEnter();
    assert.equal(answers.length, 2);
  } finally { cleanup(); }
});

test('removing the chosen repository goes back to the project folder and unticks the box', async () => {
  try {
    const d = await openDialog();
    await d.choose('/repo');
    d.tick();
    const row = d.el('#np-folders').children.find(r => r.dataset.path === '/repo');
    row.children.find(c => c.className === 'np-x').onclick();
    assert.equal(d.el('#np-notes').value, '');
    assert.equal(d.el('#np-notes-preview').children.length, 0);
    assert.equal(d.el('#np-notes-ref').children.length, 0);
    await d.choose('/lib');
    assert.equal(all(d.el('#np-notes-ref')).find(c => c.type === 'checkbox').checked, false);
    await d.create.onclick();
    assert.equal(d.calls.create[0].notesFolder, '/lib');
    assert.deepEqual(d.calls.reference, []);
  } finally { cleanup(); }
});
