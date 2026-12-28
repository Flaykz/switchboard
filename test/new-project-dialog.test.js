const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const view = require('../public/project-notes-view');
const dialogModule = require('../public/new-project-dialog');

/** Just enough DOM for the preview, the reference box and the dialog. */
function fakeDocument() {
  const make = (tag) => {
    const found = new Map();
    let asked = null;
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
      // The two buttons of a repository's question, also only in the markup.
      querySelectorAll(sel) {
        if (sel !== '.np-ask-btn') return [];
        asked ||= ['in-place', 'worktree'].map(mode => Object.assign(make('button'), { dataset: { mode } }));
        return asked;
      },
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
const plain = (value) => JSON.parse(JSON.stringify(value));

const referenceFiles = [{ name: 'AGENTS.md', action: 'append', added: '\nRead @docs/switchboard/instructions.md <b>\n', seen: 'a\n' }];
const okPreview = (notesDir, over = {}) => ({
  ok: true, notesDir, hasNotes: true,
  files: [{ name: 'plan.md', state: 'kept' }, { name: 'todos.md', state: 'later' }, { name: 'instructions.md', state: 'created' }],
  reference: { ok: true, done: false, files: referenceFiles },
  usedBy: [],
  ...over,
});

/** What the main process found for a directory. */
const found = (sessionIds = [], assignedElsewhere = 0) => ({ ok: true, sessionIds, assignedElsewhere });

const twoRepos = { name: 'Demo', folders: [{ path: '/repo', mode: 'in-place' }, { path: '/lib', mode: 'in-place' }] };

/**
 * The real showNewProjectDialog, on the fake DOM and a fake main process.
 * Folders under /plain are not repositories.
 */
async function openDialog(api = {}, options = twoRepos) {
  const source = fs.readFileSync(path.join(__dirname, '..', 'public', 'new-project-dialog.js'), 'utf8');
  const calls = { preview: [], create: [], reference: [], assign: [], alerts: [] };
  const picks = [];
  const document = fakeDocument();
  const window = {
    api: {
      getProjectsRoot: async () => '/home/Switchboard',
      getFolderGitStatus: async (p) => (p.startsWith('/plain') ? { git: false } : { git: true, branch: 'main' }),
      listEnvFiles: async () => null,
      browseFolder: async () => picks.shift() ?? null,
      previewNotesFolder: async (spec) => { calls.preview.push(spec.folder); return okPreview(`${spec.folder}/docs/switchboard`); },
      createProject: async (spec) => { calls.create.push(plain(spec)); return { ok: true, project: { id: 'p1' }, errors: [], notesErrors: [] }; },
      addInstructionsReference: async (...args) => { calls.reference.push(args); return { ok: true }; },
      getSessionCandidates: async () => found(),
      assignSessions: async (id, ids) => { calls.assign.push([id, plain(ids)]); return { ok: true, assigned: ids.length, ignored: 0 }; },
      ...api,
    },
  };
  global.document = document;
  global.window = window;
  const context = vm.createContext({
    ...view, document, window, activeTab: 'sessions', projectsUi: {},
    PICONS: { plus: () => '', folder: () => '', branch: () => '' },
    escapeHtml: (s) => String(s), escapeAttr: (s) => String(s), pathBasename: (p) => p.split(/[\\/]/).filter(Boolean).pop(),
    setProjectTab() {}, saveProjectsUi() {}, loadProjects: async () => {}, showProjectOverview() {},
    alert: (message) => calls.alerts.push(message),
  });
  vm.runInContext(source, context);
  await window.showNewProjectDialog(options);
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
  // Not awaited: the click resolves only once the folder has answered.
  const pick = async (folderPath, button = '#np-pick-workdir') => { picks.push(folderPath); el(button).onclick(); await settle(); };
  const add = (folderPath) => pick(folderPath, '#np-add-folder');
  const type = (value) => { el('#np-name').value = value; el('#np-name').listeners.input(); };
  const rows = (sel) => el(sel).children.filter(r => r.dataset.path).map(r => r.dataset.path);
  const row = (folderPath) => [...el('#np-workdir').children, ...el('#np-folders').children].find(r => r.dataset.path === folderPath);
  const removeRow = async (folderPath) => { row(folderPath).children.find(c => c.className === 'np-x').onclick(); await settle(); };
  const answer = async (folderPath, mode) => {
    row(folderPath).children.find(c => c.className === 'np-ask').querySelectorAll('.np-ask-btn').find(b => b.dataset.mode === mode).onclick();
    await settle();
  };
  const notesValue = () => el('#np-notes').value;
  const name = () => el('#np-name').value;
  return { calls, document, el, choose, tick, create, pressEnter, pick, add, type, rows, row, removeRow, answer, notesValue, name };
}

const cleanup = () => { delete global.document; delete global.window; };
/** A test on the dialog, with the globals removed afterwards. */
const dialogTest = (title, run) => test(title, async () => { try { await run(); } finally { cleanup(); } });

test('the proposed name follows the folder until the user types one', () => {
  const { proposedName } = dialogModule;
  assert.equal(proposedName({ name: '', typed: false, workingDirectory: 'C:\\w\\my app\\' }), 'my app');
  assert.equal(proposedName({ name: 'old', typed: false, workingDirectory: '/w/site' }), 'site');
  assert.equal(proposedName({ name: 'Mine', typed: true, workingDirectory: '/w/site' }), 'Mine');
  assert.equal(proposedName({ name: 'site', typed: false, workingDirectory: '' }), '');
  assert.equal(proposedName({ name: '', typed: false, workingDirectory: 'D:\\' }), '');
});

test('notes default to the working directory only for a repository used as it is', () => {
  const { defaultNotesFolder } = dialogModule;
  const repo = { path: '/r', mode: 'in-place', git: { git: true } };
  assert.equal(defaultNotesFolder(repo), '/r');
  for (const other of [null, { ...repo, mode: 'worktree' }, { ...repo, mode: null }, { ...repo, git: null },
    { ...repo, git: { git: false } }, { ...repo, notesRefused: 'why' }]) {
    assert.equal(defaultNotesFolder(other), '');
  }
});

dialogTest('the working directory proposes the name, which a typed one survives', async () => {
  const d = await openDialog({}, {});
  assert.equal(d.name(), '');
  await d.pick('/plain/site');
  assert.equal(d.name(), 'site');
  await d.pick('/plain/shop');
  assert.equal(d.name(), 'shop');
  assert.deepEqual(d.rows('#np-workdir'), ['/plain/shop']);
  assert.deepEqual(d.rows('#np-folders'), [], 'the replaced folder is dropped');
  d.type('Mine');
  await d.pick('/plain/site');
  assert.equal(d.name(), 'Mine');
  await d.removeRow('/plain/site');
  assert.equal(d.name(), 'Mine');
  d.type('');
  await d.pick('/plain/site');
  assert.equal(d.name(), 'site', 'an emptied field is proposed again');
  await d.removeRow('/plain/site');
  assert.equal(d.name(), '');
});

dialogTest('a name passed in counts as typed', async () => {
  const d = await openDialog({}, { name: 'Given', workingDirectory: '/plain/site' });
  assert.equal(d.name(), 'Given');
  await d.pick('/plain/other');
  assert.equal(d.name(), 'Given');
});

dialogTest('a repository used as it is gets the notes by default, and is sent first', async () => {
  const d = await openDialog({}, {});
  await d.add('/lib');
  await d.pick('/repo');
  assert.equal(d.notesValue(), '', 'not decided yet');
  assert.equal(d.create.disabled, true);
  await d.answer('/repo', 'in-place');
  assert.equal(d.notesValue(), '/repo');
  assert.deepEqual(d.calls.preview, ['/repo']);
  assert.ok(texts(d.el('#np-notes-preview')).includes('already there, kept as is'));
  assert.equal(all(d.el('#np-notes-ref')).find(c => c.type === 'checkbox').checked, false);
  assert.match(d.el('#np-preview').innerHTML, /Sessions start in \/repo and/);
  await d.answer('/lib', 'in-place');
  assert.match(d.el('#np-preview').innerHTML, /Working directory[\s\S]*Also works in place/);
  assert.deepEqual(d.calls.preview, ['/repo'], 'the same folder is not loaded again');
  await d.create.onclick();
  const [sent] = d.calls.create;
  assert.equal(sent.workingDirectory, '/repo');
  assert.equal(sent.notesFolder, '/repo');
  assert.equal(sent.name, 'repo');
  assert.deepEqual(sent.folders.map(f => [f.path, f.mode]), [['/repo', 'in-place'], ['/lib', 'in-place']]);
});

dialogTest('a worktree, a plain folder and no working directory keep the notes in the project folder', async () => {
  const worktree = await openDialog({}, {});
  await worktree.pick('/repo');
  await worktree.answer('/repo', 'worktree');
  assert.equal(worktree.notesValue(), '');
  assert.match(worktree.el('#np-preview').innerHTML, /Sessions start in repos\/repo and/);
  assert.match(worktree.el('#np-preview').innerHTML, /working directory/);
  await worktree.create.onclick();
  assert.equal(worktree.calls.create[0].workingDirectory, '/repo');
  assert.equal('notesFolder' in worktree.calls.create[0], false);
  cleanup();

  const folder = await openDialog({}, {});
  await folder.pick('/plain/site');
  assert.equal(folder.notesValue(), '');
  await folder.create.onclick();
  assert.equal(folder.calls.create[0].workingDirectory, '/plain/site');
  cleanup();

  const none = await openDialog();
  assert.equal(none.notesValue(), '', 'an additional repository is never the default');
  assert.match(none.el('#np-preview').innerHTML, /Sessions start in the project folder/);
  await none.create.onclick();
  assert.equal('workingDirectory' in none.calls.create[0], false);
  assert.deepEqual([...worktree.calls.preview, ...folder.calls.preview, ...none.calls.preview], []);
});

dialogTest('the default follows the working directory until a choice is made, then the choice holds', async () => {
  const d = await openDialog({}, {});
  await d.add('/lib');
  await d.answer('/lib', 'in-place');
  await d.pick('/repo');
  await d.answer('/repo', 'in-place');
  await d.pick('/other');
  await d.answer('/other', 'in-place');
  assert.equal(d.notesValue(), '/other');
  await d.removeRow('/other');
  assert.equal(d.notesValue(), '');
  await d.pick('/repo');
  await d.answer('/repo', 'in-place');
  await d.choose('/lib');
  await d.pick('/third');
  await d.answer('/third', 'in-place');
  assert.equal(d.notesValue(), '/lib', 'chosen, so kept');
  await d.removeRow('/lib');
  assert.equal(d.notesValue(), '/third', 'no longer possible, so the default again');
  await d.choose('');
  await d.pick('/fourth');
  await d.answer('/fourth', 'in-place');
  assert.equal(d.notesValue(), '', 'the project folder was chosen');
});

dialogTest('a refused default falls back to the project folder once, a refused choice stays', async () => {
  const asked = [];
  const d = await openDialog({ previewNotesFolder: async ({ folder }) => { asked.push(folder); return { ok: false, error: 'docs links outside' }; } }, {});
  await d.pick('/repo');
  await d.answer('/repo', 'in-place');
  assert.equal(d.notesValue(), '');
  assert.ok(texts(d.el('#np-notes-preview')).includes('Not kept in the repository: docs links outside'));
  assert.equal(d.create.disabled, false);
  await d.add('/plain/x');
  assert.deepEqual(asked, ['/repo'], 'no retry on the next render');
  await d.choose('/repo');
  assert.deepEqual(asked, ['/repo', '/repo']);
  assert.equal(d.notesValue(), '/repo');
  assert.ok(texts(d.el('#np-notes-preview')).includes('docs links outside'));
});

dialogTest('the reason of a refused default goes away with its folder', async () => {
  const d = await openDialog({ previewNotesFolder: async () => ({ ok: false, error: 'docs links outside' }) }, {});
  await d.pick('/repo');
  await d.answer('/repo', 'in-place');
  assert.ok(texts(d.el('#np-notes-preview')).includes('Not kept in the repository: docs links outside'));
  await d.removeRow('/repo');
  assert.equal(d.el('#np-notes-preview').children.length, 0);
});

dialogTest('one folder is never in both places, and moving it up keeps what was decided', async () => {
  const d = await openDialog({}, {});
  await d.add('C:\\w\\App');
  await d.answer('C:\\w\\App', 'in-place');
  await d.pick('c:/w/app/');
  assert.deepEqual(d.rows('#np-workdir'), ['C:\\w\\App']);
  assert.deepEqual(d.rows('#np-folders'), []);
  assert.equal(d.notesValue(), 'C:\\w\\App');
  await d.add('c:\\W\\APP\\');
  assert.deepEqual(d.rows('#np-folders'), []);
  await d.create.onclick();
  assert.equal(d.calls.create[0].folders.length, 1);
});

dialogTest('a late answer about a removed or replaced folder changes nothing', async () => {
  const late = deferred();
  const d = await openDialog({ getFolderGitStatus: (p) => (p === '/slow' ? late.promise : Promise.resolve({ git: false })) }, {});
  await d.pick('/slow');
  assert.equal(d.create.disabled, true, 'blocked while the working directory is checked');
  await d.pick('/plain/site');
  assert.equal(d.create.disabled, false);
  late.resolve({ git: true, branch: 'main' });
  await settle();
  assert.deepEqual(d.rows('#np-workdir'), ['/plain/site']);
  assert.deepEqual(d.rows('#np-folders'), []);
  assert.equal(d.notesValue(), '');
  assert.equal(d.create.disabled, false);
});

dialogTest('a folder already used by another project is said so, and can be left', async () => {
  const usedBy = [{ id: 'a', name: 'Alpha <b>', status: 'active' }, { id: 'b', name: 'Beta', status: 'done' }];
  const d = await openDialog({ previewNotesFolder: async ({ folder }) => okPreview(`${folder}/docs/switchboard`, { usedBy }) }, {});
  await d.pick('/repo');
  await d.answer('/repo', 'in-place');
  assert.equal(d.notesValue(), '/repo', 'the warning changes nothing by itself');
  assert.equal(d.create.disabled, false);
  assert.ok(texts(d.el('#np-notes-preview')).includes(
    '"Alpha <b>" and "Beta" (done) already keep their plan and todos there. All these projects would share the same plan and todos.'));
  const keep = all(d.el('#np-notes-preview')).find(c => c.textContent === 'Keep them in the project folder');
  keep.onclick();
  assert.equal(d.notesValue(), '');
  assert.equal(d.el('#np-notes-preview').children.length, 0);
  await d.pick('/other');
  await d.answer('/other', 'in-place');
  assert.equal(d.notesValue(), '', 'it counts as a choice');
});

test('the warning for one project, and none without any', () => {
  const spec = { folder: '/r' };
  const warning = (usedBy) => view.notesPreviewModel({ spec, loading: false, result: okPreview('/r', { usedBy }) }).warning;
  assert.equal(warning([{ name: 'Alpha', status: 'active' }]),
    '"Alpha" already keeps its plan and todos there. The two projects would share the same plan and todos.');
  assert.equal(warning([]), '');
  assert.equal(warning(undefined), '');
});

dialogTest('creating with the notes in a repository sends the folder, then the reference as shown', async () => {
  const d = await openDialog();
  assert.deepEqual(d.el('#np-notes').children.map(o => o.value), ['', '/repo', '/lib']);
  assert.equal(d.notesValue(), '');
  await d.choose('/repo');
  assert.deepEqual(d.calls.preview, ['/repo']);
  assert.ok(texts(d.el('#np-notes-preview')).includes('already there, kept as is'));
  assert.ok(texts(d.el('#np-notes-ref')).includes('Read @docs/switchboard/instructions.md <b>'), 'shown as text');
  assert.equal(all(d.el('#np-notes-ref')).find(c => c.type === 'checkbox').checked, false);
  d.tick();
  await d.create.onclick();
  assert.equal(d.calls.create[0].notesFolder, '/repo');
  assert.deepEqual(d.calls.reference, [['p1', referenceFiles]]);
  assert.deepEqual(d.calls.alerts, []);
  assert.equal(d.document.body.children.length, 0);
});

dialogTest('by default, and with the box unticked, nothing about notes or references is sent', async () => {
  const d = await openDialog();
  await d.create.onclick();
  assert.equal('notesFolder' in d.calls.create[0], false);
  assert.deepEqual([d.calls.preview, d.calls.reference], [[], []]);
});

dialogTest('a failed reference leaves the project created and says so', async () => {
  const d = await openDialog({ addInstructionsReference: async () => ({ ok: false, error: 'The guidance files changed since they were shown.' }) });
  await d.choose('/repo');
  d.tick();
  await d.create.onclick();
  assert.equal(d.document.body.children.length, 0);
  assert.deepEqual(d.calls.alerts, ['Project created.\n\nThe reference was not added: The guidance files changed since they were shown. Add it from Settings.']);
});

dialogTest('Create is blocked while the folder is checked, and Enter does not get past it', async () => {
  const answer = deferred();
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
});

dialogTest('a second Enter does not create twice, and a refusal gives the button back', async () => {
  const answers = [];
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
});

dialogTest('removing the chosen repository goes back to the project folder and unticks the box', async () => {
  const d = await openDialog();
  await d.choose('/repo');
  d.tick();
  await d.removeRow('/repo');
  assert.equal(d.notesValue(), '');
  assert.equal(d.el('#np-notes-preview').children.length, 0);
  assert.equal(d.el('#np-notes-ref').children.length, 0);
  await d.choose('/lib');
  assert.equal(all(d.el('#np-notes-ref')).find(c => c.type === 'checkbox').checked, false);
  await d.create.onclick();
  assert.equal(d.calls.create[0].notesFolder, '/lib');
  assert.deepEqual(d.calls.reference, []);
});

const attachBox = (d) => all(d.el('#np-attach')).find(c => c.type === 'checkbox');
const setBox = (d, checked) => { const box = attachBox(d); box.checked = checked; box.onchange(); };
const fromSessions = { workingDirectory: '/plain/site', attachSessions: true };
const threeSessions = async () => found(['a', 'b', 'c']);

test('the attach box follows the choice, else is ticked only where it was asked for', () => {
  const { attachChecked, attachLabel, elsewhereNote } = dialogModule;
  assert.equal(attachChecked({ choice: null, attachSessions: true, atOrigin: true }), true);
  assert.equal(attachChecked({ choice: null, attachSessions: true, atOrigin: false }), false);
  assert.equal(attachChecked({ choice: null, attachSessions: false, atOrigin: true }), false);
  assert.equal(attachChecked({ choice: false, attachSessions: true, atOrigin: true }), false);
  assert.equal(attachChecked({ choice: true, attachSessions: false, atOrigin: false }), true);
  assert.equal(attachLabel(1), 'Attach the existing session');
  assert.equal(attachLabel(4), 'Attach the 4 existing sessions');
  assert.equal(elsewhereNote(0), '');
  assert.equal(elsewhereNote(undefined), '');
  assert.equal(elsewhereNote(1), '1 session of another project stays where it is.');
  assert.equal(elsewhereNote(2), '2 sessions of other projects stay where they are.');
});

dialogTest('opened from the Sessions tab, the sessions shown are attached before the project is shown', async () => {
  const order = [];
  const d = await openDialog({
    getSessionCandidates: async () => found(['a', 'b', 'c'], 2),
    assignSessions: async (id, ids) => { order.push(['assign', id, plain(ids), d.document.body.children.length]); return { ok: true }; },
  }, fromSessions);
  assert.equal(attachBox(d).checked, true);
  assert.ok(texts(d.el('#np-attach')).includes('Attach the 3 existing sessions'));
  assert.ok(texts(d.el('#np-attach')).includes('2 sessions of other projects stay where they are.'));
  assert.match(d.el('#np-preview').innerHTML, /The 3 existing sessions are attached to it\./);
  await d.create.onclick();
  assert.deepEqual(order, [['assign', 'p1', ['a', 'b', 'c'], 1]], 'before the dialog closes');
  assert.deepEqual(d.calls.alerts, []);
});

dialogTest('unticked, or opened another way, nothing is attached', async () => {
  const unticked = await openDialog({ getSessionCandidates: threeSessions }, fromSessions);
  setBox(unticked, false);
  assert.doesNotMatch(unticked.el('#np-preview').innerHTML, /attached to it/);
  await unticked.add('/plain/more');
  assert.equal(attachBox(unticked).checked, false, 'the choice holds across renders');
  await unticked.create.onclick();
  assert.deepEqual(unticked.calls.assign, []);
  cleanup();

  const other = await openDialog({ getSessionCandidates: threeSessions }, {});
  assert.equal(attachBox(other), undefined, 'no working directory yet');
  await other.pick('/plain/site');
  assert.equal(attachBox(other).checked, false);
  await other.create.onclick();
  assert.deepEqual(other.calls.assign, []);
});

dialogTest('a change of directory forgets the choice; going back restores the default', async () => {
  const d = await openDialog({ getSessionCandidates: async (p) => found([p]) }, fromSessions);
  setBox(d, false);
  await d.pick('/plain/other');
  assert.equal(attachBox(d).checked, false);
  setBox(d, true);
  await d.pick('/plain/third');
  assert.equal(attachBox(d).checked, false);
  await d.pick('/plain/site');
  assert.equal(attachBox(d).checked, true);
  await d.removeRow('/plain/site');
  assert.equal(d.el('#np-attach').children.length, 0);
});

dialogTest('no sessions, or a failed search, means no box and creation still works', async () => {
  const answers = [
    async () => found(),
    async () => ({ error: 'Folder must be an existing directory' }),
    async () => { throw new Error('ipc'); },
  ];
  for (const getSessionCandidates of answers) {
    const d = await openDialog({ getSessionCandidates }, fromSessions);
    assert.equal(d.el('#np-attach').children.length, 0);
    assert.equal(d.create.disabled, false);
    await d.create.onclick();
    assert.equal(d.calls.create.length, 1);
    assert.deepEqual([d.calls.assign, d.calls.alerts], [[], []]);
    cleanup();
  }
  const elsewhere = await openDialog({ getSessionCandidates: async () => found([], 1) }, fromSessions);
  assert.equal(attachBox(elsewhere), undefined);
  assert.ok(texts(elsewhere.el('#np-attach')).includes('1 session of another project stays where it is.'));
});

dialogTest('a late answer for a replaced directory or a closed dialog is ignored', async () => {
  const late = deferred();
  const d = await openDialog({ getSessionCandidates: (p) => (p === '/plain/slow' ? late.promise : Promise.resolve(found(['new']))) },
    { workingDirectory: '/plain/slow', attachSessions: true });
  assert.equal(d.create.disabled, true, 'blocked while the sessions are looked for');
  d.pressEnter();
  assert.equal(d.calls.create.length, 0);
  await d.pick('/plain/site');
  assert.equal(d.create.disabled, false);
  late.resolve(found(['old', 'older']));
  await settle();
  assert.ok(texts(d.el('#np-attach')).includes('Attach the existing session'));
  cleanup();

  const after = deferred();
  const closed = await openDialog({ getSessionCandidates: () => after.promise }, fromSessions);
  closed.el('.add-project-cancel-btn').onclick();
  after.resolve(found(['a']));
  await settle();
  assert.equal(closed.el('#np-attach').children.length, 0);
});

dialogTest('the search is for the chosen directory, also with a new worktree, and the ids are those on screen', async () => {
  const creation = deferred();
  let ids = ['a'];
  const searched = [];
  const d = await openDialog({ getSessionCandidates: async (p) => { searched.push(p); return found(ids); }, createProject: () => creation.promise },
    { attachSessions: true, workingDirectory: '/repo' });
  await d.answer('/repo', 'worktree');
  assert.equal(attachBox(d).checked, true);
  assert.deepEqual(searched, ['/repo']);
  const done = d.create.onclick();
  ids = ['b'];
  await d.pick('/plain/site');
  creation.resolve({ ok: true, project: { id: 'p1' } });
  await done;
  assert.deepEqual(d.calls.assign, [['p1', ['a']]]);
});

dialogTest('a failed attachment leaves the project created and says so', async () => {
  for (const assignSessions of [async () => ({ error: 'Project not found' }), async () => { throw new Error('Project not found'); }]) {
    const d = await openDialog({ getSessionCandidates: threeSessions, assignSessions }, fromSessions);
    await d.create.onclick();
    assert.equal(d.document.body.children.length, 0);
    assert.deepEqual(d.calls.alerts, ['Project created.\n\nThe existing sessions were not attached: Project not found\n\nUse "Move to project…" on them in the Sessions tab.']);
    cleanup();
  }
});

dialogTest('sessions that could not be attached any more are reported', async () => {
  const d = await openDialog({ getSessionCandidates: threeSessions, assignSessions: async () => ({ ok: true, assigned: 1, ignored: 2 }) }, fromSessions);
  await d.create.onclick();
  assert.match(d.calls.alerts[0], /1 of 3 existing sessions were attached/);
});

dialogTest('a refused creation attaches nothing', async () => {
  const d = await openDialog({ getSessionCandidates: threeSessions, createProject: async () => ({ error: 'Taken' }) }, fromSessions);
  await d.create.onclick();
  assert.deepEqual(d.calls.assign, []);
  assert.equal(attachBox(d).checked, true);
});
