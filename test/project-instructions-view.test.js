const test = require('node:test');
const assert = require('node:assert/strict');

const view = require('../public/project-instructions-view');

/** Just enough DOM for the row and its dialog. */
function fakeDocument() {
  const make = (tag) => ({
    tag, children: [], parent: null, dataset: {}, textContent: '', isConnected: true, listeners: {},
    setAttribute() {}, focus() {},
    appendChild(child) { child.parent = this; this.children.push(child); return child; },
    append(...all) { all.forEach(c => this.appendChild(c)); },
    replaceChildren(...all) { this.children = []; this.append(...all); },
    remove() { this.parent.children = this.parent.children.filter(c => c !== this); },
  });
  const body = make('body');
  return { body, createElement: make, addEventListener() {}, removeEventListener() {} };
}

const all = (el) => [el, ...el.children.flatMap(all)];
const button = (el, label) => all(el).find(c => c.tag === 'button' && c.textContent === label);
const settle = () => new Promise(resolve => setImmediate(resolve));

test('the row models say what is there and what the action would write', () => {
  assert.deepEqual(view.instructionsModel({ ok: true, state: 'current' }), { detail: 'instructions.md is up to date', action: null });
  const different = view.instructionsModel({ ok: true, state: 'different', current: 'ours', proposed: 'theirs' });
  assert.equal(different.action, 'Update…');
  assert.match(different.preview.note, /your team's own adaptation/);
  assert.deepEqual(different.preview.sections.map(s => s.text), ['ours', 'theirs']);
  assert.equal(view.instructionsModel({ ok: false, error: 'Notes not found: x' }).detail, 'Notes not found: x');
  assert.equal(view.referenceModel({ ok: true, done: true, files: [{ name: 'AGENTS.md', action: 'done' }] }).action, null);
  assert.equal(view.referenceModel({ ok: false, error: 'why' }).detail, 'why');
});

test('clicking through writes what was previewed, and cancelling writes nothing', async () => {
  const calls = [];
  const files = [{ name: 'AGENTS.md', action: 'append', added: '\nthe line <b>\n', seen: 'a\n' }];
  global.document = fakeDocument();
  global.window = {
    api: {
      getProjectInstructions: async () => ({ ok: true, instructions: { ok: true, state: 'missing', current: null, proposed: 'P', filePath: '/f' }, reference: { ok: true, done: false, files } }),
      writeProjectInstructions: async (...args) => { calls.push(['write', ...args]); return { ok: true }; },
      addInstructionsReference: async (...args) => { calls.push(['reference', ...args]); return { ok: true }; },
    },
  };
  try {
    const container = document.createElement('div');
    await view.loadAgentInstructionsRow({ id: 'p1' }, container);
    button(container, 'Create…').onclick();
    button(document.body, 'Cancel').onclick();
    await settle();
    assert.deepEqual(calls, []);
    assert.equal(document.body.children.length, 0);

    button(container, 'Create…').onclick();
    button(document.body, 'Create').onclick();
    await settle();
    button(container, 'Add reference…').onclick();
    assert.ok(all(document.body).some(e => e.tag === 'pre' && e.textContent === 'the line <b>'), 'shown as text');
    button(document.body, 'Add').onclick();
    await settle();
    assert.deepEqual(calls, [['write', 'p1', null], ['reference', 'p1', files]]);
  } finally { delete global.document; delete global.window; }
});

const texts = (el) => all(el).map(e => e.textContent).join('|');
const statusWith = (state) => ({
  ok: true,
  instructions: { ok: true, state, current: null, proposed: 'P', filePath: '/f' },
  reference: { ok: true, done: false, files: [{ name: 'AGENTS.md', action: 'append', added: 'x', seen: 'a' }] },
});

test('a partial failure names the files already modified', async () => {
  const alerts = [];
  let written = ['CLAUDE.md'];
  global.document = fakeDocument();
  global.alert = (message) => alerts.push(message);
  global.window = {
    api: {
      getProjectInstructions: async () => statusWith('current'),
      addInstructionsReference: async () => ({ ok: false, error: 'EACCES', written }),
    },
  };
  try {
    const container = document.createElement('div');
    await view.loadAgentInstructionsRow({ id: 'p1' }, container);
    for (const next of [[], null]) {
      button(container, 'Add reference…').onclick();
      button(document.body, 'Add').onclick();
      await settle();
      written = next;
    }
    assert.deepEqual(alerts, ['EACCES\n\nAlready modified: CLAUDE.md', 'EACCES']);
  } finally { delete global.document; delete global.window; delete global.alert; }
});

test('a row is never rendered for a project other than the one displayed', async () => {
  const pending = [];
  global.document = fakeDocument();
  global.window = {
    api: {
      getProjectInstructions: (id) => id === 'slow'
        ? new Promise(resolve => pending.push(resolve))
        : Promise.resolve(statusWith(id === 'b' ? 'current' : 'missing')),
      writeProjectInstructions: async () => ({ ok: true }),
    },
  };
  try {
    // The first load answers after another project took the element over.
    const shared = document.createElement('div');
    const first = view.loadAgentInstructionsRow({ id: 'slow' }, shared);
    await view.loadAgentInstructionsRow({ id: 'b' }, shared);
    pending[0](statusWith('missing'));
    await first;
    assert.match(texts(shared), /instructions\.md is up to date/);
    assert.equal(button(shared, 'Create…'), undefined);

    // Project B is displayed while A's dialog is open: B's row stays B's.
    const a = document.createElement('div');
    await view.loadAgentInstructionsRow({ id: 'a' }, a);
    button(a, 'Create…').onclick();
    a.isConnected = false;
    const b = document.createElement('div');
    await view.loadAgentInstructionsRow({ id: 'b' }, b);
    document.getElementById = () => b;
    button(document.body, 'Create').onclick();
    await settle();
    assert.match(texts(b), /instructions\.md is up to date/);
    assert.equal(button(b, 'Create…'), undefined);

    // The same project rendered again does get the fresh state.
    const again = document.createElement('div');
    again.dataset.projectId = 'a';
    button(a, 'Create…').onclick();
    document.getElementById = () => again;
    button(document.body, 'Create').onclick();
    await settle();
    assert.ok(button(again, 'Create…'));
  } finally { delete global.document; delete global.window; }
});
