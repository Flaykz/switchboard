const test = require('node:test');
const assert = require('node:assert/strict');

const view = require('../public/project-notes-view');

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
