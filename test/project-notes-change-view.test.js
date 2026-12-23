const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const state = require('../public/project-notes-state-view');
const change = require('../public/project-notes-change-view');

/** Just enough DOM for the dialog. */
function fakeDocument() {
  const make = (tag) => ({
    tag, children: [], parent: null, style: {}, textContent: '', value: '', className: '',
    setAttribute() {}, focus() {},
    appendChild(child) { child.parent = this; this.children.push(child); return child; },
    append(...all) { all.forEach(c => this.appendChild(c)); },
    replaceChildren(...all) { this.children = []; this.append(...all); },
    remove() { if (this.parent) this.parent.children = this.parent.children.filter(c => c !== this); },
  });
  return { body: make('body'), createElement: make, addEventListener() {}, removeEventListener() {} };
}

const all = (el) => [el, ...el.children.flatMap(all)];
const settle = () => new Promise(resolve => setImmediate(resolve));

const REPO = 'C:\\w\\app';
const NOTES = `${REPO}\\docs\\switchboard`;
const project = (over = {}) => ({ id: 'p', root: 'C:\\sb\\p', notesDir: NOTES, notesError: null, folders: [{ path: REPO, mode: 'in-place' }], ...over });
const preview = (notesDir, over = {}) => ({ loading: false, result: { ok: true, notesDir, hasNotes: true, files: [], ...over } });

test('going back to the project folder says what stays, and an empty target needs consent', () => {
  const base = { project: project(), folder: null, preview: preview(null, { hasNotes: false }), running: 2 };
  const model = change.notesChangeModel(base);
  assert.equal(model.needsEmpty, true);
  assert.equal(model.canSubmit, false);
  assert.ok(model.emptyText.includes(`existing notes stay in ${NOTES}`));
  assert.ok(model.messages.some(m => /reference line .* stay in place/.test(m)));
  assert.ok(model.messages.some(m => /^2 sessions are running\. Restart them/.test(m)));
  const agreed = change.notesChangeModel({ ...base, allowEmpty: true });
  assert.equal(agreed.canSubmit, true);
  assert.deepEqual(agreed.request, { folder: null, expected: NOTES, allowEmpty: true });
});

test('the current place is not chosen again, unless its folder has to be attached again', () => {
  const same = { project: project(), folder: REPO, preview: preview(NOTES.toLowerCase()) };
  assert.equal(change.notesChangeModel(same).canSubmit, false);
  assert.equal(change.notesChangeModel({ ...same, project: project({ notesError: 'Notes not found: not attached' }) }).canSubmit, true);
});

test('replacing is offered only for a missing folder, and keeps the unsaved text of a note', () => {
  const unsaved = { name: 'plan.md', isNote: true };
  const base = { project: project({ notesCarrierMissing: true }), folder: 'D:\\app', preview: preview('D:\\app\\docs\\switchboard') };
  const plain = change.notesChangeModel(base, unsaved);
  assert.equal(plain.offerReplace, true);
  assert.ok(plain.messages.some(m => /drive that is not mounted/.test(m)));
  assert.equal(plain.canSubmit, false, 'without replacing, save or discard first');
  assert.equal(change.notesChangeModel({ ...base, discard: true }, unsaved).canSubmit, true);
  const replaced = change.notesChangeModel({ ...base, replace: true }, unsaved);
  assert.equal(replaced.keepText, true);
  assert.equal(replaced.canSubmit, true);
  assert.equal(replaced.request.replaceMissing, true);
  assert.equal(change.notesChangeModel({ ...base, replace: true }, { name: 'CLAUDE.md', isNote: false }).canSubmit, false);
  assert.equal(change.notesChangeModel({ ...base, project: project() }).offerReplace, false);
});

test('nothing is allowed while the folder is checked, refused, or being changed', () => {
  const base = { project: project(), folder: null };
  assert.equal(change.notesChangeModel({ ...base, preview: { loading: true, result: null } }).canSubmit, false);
  assert.equal(change.notesChangeModel({ ...base, preview: { loading: false, result: { ok: false, error: 'x' } } }).canSubmit, false);
  assert.equal(change.notesChangeModel({ ...base, preview: preview(null), submitting: true }).canSubmit, false);
});

test('settings and Files describe each case', () => {
  assert.equal(state.notesSettingsModel(project()).state, 'In the repository');
  assert.equal(state.notesSettingsModel(project({ notesDir: null })).path, 'C:\\sb\\p');
  assert.ok(state.notesSettingsModel(project(), true).warning.includes(`not there in ${REPO}:`));
  assert.equal(state.notesSettingsModel(project({ notesError: 'gone' })).warning, 'gone');
  assert.equal(state.notesFilesModel(project({ notesDir: null })), null);
  assert.equal(state.notesFilesModel(project()).files.length, 3);
  assert.deepEqual(state.notesFilesModel(project({ notesError: 'gone' })).files, []);
});

// The dialog, run against a fake DOM and a fake main.
async function openDialog({ current = project(), answer, unsaved = () => null } = {}) {
  global.document = fakeDocument();
  const calls = { set: [], settle: [], reloads: 0, order: [], alerts: [] };
  global.alert = (m) => calls.alerts.push(m);
  const live = { project: current };
  await change.showNotesFolderDialog(current.id, {
    api: {
      getProjectGitStatus: async () => ({ ok: true, byPath: { [REPO]: { git: true } } }),
      previewNotesFolder: async ({ folder }) => ({ ok: true, notesDir: folder && `${folder}\\docs\\switchboard`, hasNotes: folder !== null, files: [] }),
      setProjectNotesFolder: async (id, request) => { calls.set.push(request); calls.order.push('set'); return answer(live); },
      browseFolder: async () => 'D:\\other',
    },
    findProject: () => live.project,
    reload: async () => { calls.reloads++; calls.order.push('reload'); },
    running: () => 0,
    unsaved,
    save: async () => {},
    settle: (id, opts) => { calls.settle.push(opts); calls.order.push('settle'); },
  });
  const find = (test) => all(document.body).find(test);
  const select = () => find(e => e.tag === 'select');
  const button = (cls) => find(e => e.className === cls);
  const choose = async (value) => { select().value = value; await select().onchange(); await settle(); };
  const tick = async (label) => {
    const box = find(e => e.tag === 'label' && e.children[1].textContent === label).children[0];
    box.checked = true; box.onchange();
  };
  return { calls, live, find, select, choose, tick, submit: button('add-project-add-btn'), cancel: button('add-project-cancel-btn') };
}

test('a confirmed change calls main once, then drops the old state before reloading', async () => {
  let release;
  const gate = new Promise(r => { release = r; });
  const d = await openDialog({ answer: async () => { await gate; return { ok: true, project: { notesDir: null }, warnings: ['AGENTS.md could not be updated'] }; } });
  assert.deepEqual(d.select().children.map(o => o.textContent), ['Choose a folder…', 'Project folder', 'app (current)', 'Another folder…']);
  assert.equal(d.submit.disabled, true);
  await d.choose('root');
  await d.tick('Start empty');
  assert.equal(d.submit.disabled, false);
  const first = d.submit.onclick();
  const second = d.submit.onclick();
  assert.equal(d.cancel.disabled, true);
  release();
  await Promise.all([first, second]);
  assert.deepEqual(d.calls.set, [{ folder: null, expected: NOTES, allowEmpty: true }]);
  assert.deepEqual(d.calls.order, ['reload', 'set', 'settle', 'reload']);
  assert.deepEqual(d.calls.settle, [{ keepText: false, notesDir: null }]);
  assert.match(d.calls.alerts[0], /AGENTS\.md could not be updated/);
  assert.equal(document.body.children.length, 0);
});

test('CHANGED reloads and asks to choose again; a bare { error } is a failure', async () => {
  const answers = [{ ok: false, code: 'CHANGED', error: 'Changed meanwhile.' }, { error: 'IPC failed' }];
  const d = await openDialog({ answer: (live) => { live.project = project({ notesDir: null }); return answers.shift(); } });
  await d.choose('D:\\x');
  await d.choose('other');
  await d.submit.onclick();
  assert.ok(d.find(e => e.textContent.startsWith('Changed meanwhile. Check what is shown')));
  assert.equal(d.submit.disabled, true);
  assert.deepEqual(d.calls.settle, []);
  await d.choose(REPO);
  await d.submit.onclick();
  assert.equal(d.calls.set[1].expected, null, 'the reloaded value is expected now');
  assert.ok(d.find(e => e.textContent === 'IPC failed'));
  assert.equal(document.body.children.length, 1);
  d.cancel.onclick();
  assert.equal(document.body.children.length, 0);
});

test('a moved repository is located, keeping the unsaved text', async () => {
  const d = await openDialog({
    current: project({ notesCarrierMissing: true, notesError: 'Notes not found: the folder is missing' }),
    unsaved: () => ({ name: 'todos.md', isNote: true }),
    answer: () => ({ ok: true, project: { notesDir: 'D:\\other\\docs\\switchboard' }, warnings: [] }),
  });
  await d.choose('other');
  await d.tick('Replace the missing folder with this one');
  await d.submit.onclick();
  assert.deepEqual(d.calls.set, [{ folder: 'D:\\other', expected: NOTES, replaceMissing: true }]);
  assert.deepEqual(d.calls.settle, [{ keepText: true, notesDir: 'D:\\other\\docs\\switchboard' }]);
});

test('a project removed while the dialog is open closes it without a call', async () => {
  const d = await openDialog({ answer: () => assert.fail('not called') });
  await d.choose('root');
  await d.tick('Start empty');
  d.live.project = null;
  await d.submit.onclick();
  assert.equal(document.body.children.length, 0);
});

// The tabs, sliced out of projects-view.js the way notes-path.test.js does.
test('notes that cannot be read show one state with Locate, and no way to add', () => {
  const source = fs.readFileSync(path.join(__dirname, '../public/projects-view.js'), 'utf8').replace(/\r\n/g, '\n');
  const between = (start, end) => source.slice(source.indexOf(start), source.indexOf(end));
  const located = [];
  const found = {};
  const element = () => ({
    innerHTML: '',
    querySelector(sel) { return this.innerHTML.includes(sel.replace(/^[#.]/, '')) ? (found[sel] ||= element()) : null; },
    querySelectorAll: () => [],
  });
  const context = vm.createContext({
    escapeHtml: (s) => s, PICONS: { plus: () => '', file: () => '' },
    fileContent: () => '', parsePlan: () => ({ phases: [] }), parseTodos: () => [], hasPlanText: () => false,
    recentFilesHtml: () => '', bindRecentFilesCard() {}, bindAddedFilesCard() {}, notesAbsent: () => false,
    openNotesFolderDialog: (p) => located.push(p.id),
  });
  vm.runInContext([
    between('function renderPlanBody(', 'function buildPhaseRow('),
    between('function renderSideCards(', '// --- Settings tab ---'),
    between('function notesUnavailableHtml(', '/** Show a "Saved" mark'),
  ].join('\n'), context);
  const broken = { id: 'p', notesDir: NOTES, notesError: 'Notes not found: gone', folders: [] };
  for (const draw of [
    (el) => context.renderPlanBody(broken, el, { data: { notesError: broken.notesError } }),
    (el) => context.renderSideCards(broken, el),
  ]) {
    for (const key of Object.keys(found)) delete found[key];
    const el = element();
    draw(el);
    assert.equal(el.innerHTML.split('Notes not found: gone').length, 2);
    assert.doesNotMatch(el.innerHTML, /No plan yet|Nothing open|plan-todo-add|ws-todo-add/);
    found['.ws-notes-locate'].onclick();
  }
  assert.deepEqual(located, ['p', 'p']);
});

test('missing notes chosen again at the current place can be started empty', () => {
  const broken = project({ notesError: 'Notes not found: not attached' });
  const same = { project: broken, folder: REPO, preview: preview(NOTES, { hasNotes: false }) };
  const model = change.notesChangeModel(same);
  assert.equal(model.needsEmpty, true);
  assert.equal(model.canSubmit, false);
  const agreed = change.notesChangeModel({ ...same, allowEmpty: true });
  assert.equal(agreed.canSubmit, true);
  assert.equal(agreed.request.allowEmpty, true);
});
