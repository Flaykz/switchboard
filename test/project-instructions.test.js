const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { parsePlan } = require('../public/plan-parser');
const { instructionsText, instructionsStatus, writeInstructions } = require('../project-instructions');
const { REFERENCE_LINE, importsAgents, referencePreview, addReference } = require('../project-reference');

/** A folder that looks like a repository, with a project keeping its notes in it. */
function setup({ instructions = true } = {}) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'switchboard-instr-'));
  const repo = path.join(base, 'repo');
  fs.mkdirSync(path.join(repo, '.git'), { recursive: true });
  const project = { root: path.join(base, 'root'), notesDir: path.join(repo, 'docs', 'switchboard') };
  const folders = [{ path: repo }];
  if (instructions) assert.equal(writeInstructions(project, folders, null).written, true);
  const at = (name) => path.join(repo, name);
  return {
    base, repo, project, folders, at,
    put: (name, text) => fs.writeFileSync(at(name), text),
    get: (name) => fs.readFileSync(at(name), 'utf8'),
    preview: () => referencePreview(project, folders),
    apply: (files) => addReference(project, folders, files),
    cleanup: () => fs.rmSync(base, { recursive: true, force: true }),
  };
}

function linkDir(target, at) {
  fs.symlinkSync(target, at, process.platform === 'win32' ? 'junction' : 'dir');
}

/** A file symlink, or false where the machine refuses them (Windows). */
function linkFile(t, target, at) {
  try { fs.symlinkSync(target, at, 'file'); return true; } catch (err) {
    if (err.code !== 'EPERM') throw err;
    t.skip('file symlinks are not allowed here');
    return false;
  }
}

test('instructions.md is portable and its tracker example parses as described', () => {
  const text = instructionsText();
  assert.doesNotMatch(text, /Switchboard(?!\/)|[A-Z]:\\|\/Users\/|\/home\/|@/);
  assert.ok(!text.includes(os.homedir()));
  for (const name of ['plan.md', 'plan-tracker.md', 'todos.md']) assert.ok(text.includes(name), name);
  assert.match(text, /same folder/);
  assert.match(text, /only when the user brings up the plan/);
  assert.match(text, /## \[x\] Phase N: title/);
  const example = text.split('```')[1];
  const plan = parsePlan(example);
  assert.deepEqual(plan.phases.map(p => [p.title, p.done]), [['Phase 1: a finished phase', true], ['Phase 2: a phase still open', false]]);
});

test('status: missing, current whatever the line endings, different', () => {
  const s = setup({ instructions: false });
  try {
    const file = path.join(s.project.notesDir, 'instructions.md');
    const missing = instructionsStatus(s.project, s.folders);
    assert.deepEqual([missing.state, missing.current], ['missing', null]);
    assert.ok(!fs.existsSync(s.at('docs')), 'looking creates nothing');
    assert.equal(writeInstructions(s.project, s.folders, null).written, true);
    fs.writeFileSync(file, instructionsText().replace(/\n/g, '\r\n'));
    assert.equal(instructionsStatus(s.project, s.folders).state, 'current');
    fs.writeFileSync(file, 'adapted\n');
    const different = instructionsStatus(s.project, s.folders);
    assert.deepEqual([different.state, different.current, different.proposed], ['different', 'adapted\n', instructionsText()]);
  } finally { s.cleanup(); }
});

test('writing keeps the line endings and refuses a file that changed since it was shown', () => {
  const s = setup();
  try {
    const file = path.join(s.project.notesDir, 'instructions.md');
    fs.writeFileSync(file, 'old\r\nrules\r\n');
    const shown = instructionsStatus(s.project, s.folders).current;
    fs.writeFileSync(file, 'edited meanwhile\n');
    assert.equal(writeInstructions(s.project, s.folders, shown).code, 'CHANGED');
    assert.equal(writeInstructions(s.project, s.folders, null).code, 'CHANGED');
    assert.equal(writeInstructions(s.project, s.folders, undefined).code, 'CHANGED');
    assert.equal(fs.readFileSync(file, 'utf8'), 'edited meanwhile\n');
    fs.writeFileSync(file, 'old\r\nrules\r\n');
    assert.equal(writeInstructions(s.project, s.folders, shown).written, true);
    assert.equal(fs.readFileSync(file, 'utf8'), instructionsText().replace(/\n/g, '\r\n'));
    // Shown as missing, then a checkout brought one.
    assert.equal(writeInstructions(s.project, s.folders, null).code, 'CHANGED');
  } finally { s.cleanup(); }
});

test('nothing is written when the repository is gone or not attached', () => {
  const s = setup({ instructions: false });
  try {
    assert.match(writeInstructions(s.project, [], null).error, /not attached/);
    assert.match(referencePreview(s.project, []).error, /not attached/);
    fs.rmSync(s.repo, { recursive: true });
    assert.match(writeInstructions(s.project, s.folders, null).error, /missing/);
    assert.ok(!fs.existsSync(s.repo));
  } finally { s.cleanup(); }
});

test('CLAUDE.md imports of AGENTS.md are seen outside code only', () => {
  for (const text of ['@AGENTS.md', '@./AGENTS.md\n', 'See @AGENTS.md.\r\n', '# T\n\n@AGENTS.md\n']) {
    assert.equal(importsAgents(text), true, text);
  }
  for (const text of ['AGENTS.md', '`@AGENTS.md`', '```\n@AGENTS.md\n```\n', '~~~md\n@AGENTS.md\n~~~', '```\n@AGENTS.md\n', 'a@AGENTS.md', '@AGENTS.md.bak', '@docs/AGENTS.md']) {
    assert.equal(importsAgents(text), false, text);
  }
});

test('a lone backtick does not hide an import in a later paragraph', () => {
  for (const eol of ['\n', '\r\n']) {
    const text = ['Press the ` key.', '', '@AGENTS.md', '', 'Run `npm test`.', ''].join(eol);
    assert.equal(importsAgents(text), true, JSON.stringify(text));
  }
  assert.equal(importsAgents('`see\n@AGENTS.md\nhere`'), false, 'a span may still wrap a line');
});

const targets = (preview) => preview.files.map(f => [f.name, f.action]);

test('which guidance files get the line', () => {
  const cases = [
    [{ 'CLAUDE.md': '@AGENTS.md\n', 'AGENTS.md': 'a\n' }, [['AGENTS.md', 'append']]],
    [{ 'CLAUDE.md': 'c\n' }, [['CLAUDE.md', 'append']]],
    [{ 'AGENTS.md': 'a\n' }, [['AGENTS.md', 'append']]],
    [{ 'CLAUDE.md': 'c\n', 'AGENTS.md': 'a\n' }, [['CLAUDE.md', 'append'], ['AGENTS.md', 'append']]],
    [{}, [['AGENTS.md', 'create'], ['CLAUDE.md', 'create']]],
    // A git symlink checked out without link support.
    [{ 'CLAUDE.md': 'AGENTS.md', 'AGENTS.md': 'a\n' }, [['AGENTS.md', 'append']]],
  ];
  for (const [files, expected] of cases) {
    const s = setup();
    try {
      for (const [name, text] of Object.entries(files)) s.put(name, text);
      const preview = s.preview();
      assert.deepEqual(targets(preview), expected, JSON.stringify(files));
      assert.equal(s.apply(preview.files).ok, true);
      const again = s.preview();
      assert.equal(again.done, true, JSON.stringify(files));
      const before = again.files.map(f => s.get(f.name));
      assert.deepEqual(s.apply(again.files).written, []);
      assert.deepEqual(again.files.map(f => s.get(f.name)), before, 'only once');
    } finally { s.cleanup(); }
  }
});

test('the two files are created as previewed when neither exists', () => {
  const s = setup();
  try {
    assert.equal(s.apply(s.preview().files).ok, true);
    assert.equal(s.get('AGENTS.md'), `${REFERENCE_LINE}\n`);
    assert.equal(s.get('CLAUDE.md'), '@AGENTS.md\n');
  } finally { s.cleanup(); }
});

test('the line is appended: existing bytes, line endings and missing final newline stay', () => {
  const L = REFERENCE_LINE;
  const cases = [
    ['a\n', `a\n\n${L}\n`],
    ['a\r\nb\r\n', `a\r\nb\r\n\r\n${L}\r\n`],
    ['a', `a\n\n${L}`],
    ['a\r\nb', `a\r\nb\r\n\r\n${L}`],
    ['a\n\n', `a\n\n${L}\n`],
    ['', `${L}\n`],
    ['\uFEFFaccentué\n', `\uFEFFaccentué\n\n${L}\n`],
  ];
  for (const [before, after] of cases) {
    const s = setup();
    try {
      s.put('AGENTS.md', before);
      assert.equal(s.apply(s.preview().files).ok, true);
      assert.equal(s.get('AGENTS.md'), after, JSON.stringify(before));
    } finally { s.cleanup(); }
  }
});

test('nothing is added when a file changed or appeared since the preview', () => {
  const s = setup();
  try {
    s.put('CLAUDE.md', 'c\n');
    s.put('AGENTS.md', 'a\n');
    let shown = s.preview().files;
    s.put('AGENTS.md', 'a, edited meanwhile\n');
    assert.equal(s.apply(shown).code, 'CHANGED');
    assert.equal(s.apply(undefined).code, 'CHANGED');
    assert.equal(s.get('CLAUDE.md'), 'c\n', 'not even the unchanged one');
    fs.rmSync(s.at('CLAUDE.md'));
    fs.rmSync(s.at('AGENTS.md'));
    shown = s.preview().files;
    s.put('CLAUDE.md', 'new\n');
    assert.equal(s.apply(shown).code, 'CHANGED');
    assert.equal(s.get('CLAUDE.md'), 'new\n');
    assert.ok(!fs.existsSync(s.at('AGENTS.md')));
  } finally { s.cleanup(); }
});

test('no reference to an instructions.md that does not exist', () => {
  const s = setup({ instructions: false });
  try {
    s.put('AGENTS.md', 'a\n');
    assert.equal(s.preview().code, 'NO_INSTRUCTIONS');
    assert.equal(s.apply([{ name: 'AGENTS.md', action: 'append', seen: 'a\n' }]).code, 'NO_INSTRUCTIONS');
    assert.equal(s.get('AGENTS.md'), 'a\n');
  } finally { s.cleanup(); }
});

test('non-files, broken links and links out of the repository are refused', () => {
  const s = setup();
  const outside = path.join(s.base, 'outside');
  fs.mkdirSync(outside);
  try {
    const refused = (pattern) => {
      const preview = s.preview();
      assert.equal(preview.ok, false);
      assert.match(preview.error, pattern);
      assert.equal(s.apply([]).ok, false);
    };
    fs.mkdirSync(s.at('AGENTS.md'));
    refused(/not a regular file/);
    fs.rmdirSync(s.at('AGENTS.md'));
    linkDir(outside, s.at('AGENTS.md'));
    refused(/links outside the repository/);
    fs.rmdirSync(outside);
    refused(/broken link/);
    fs.rmSync(s.at('AGENTS.md'), { recursive: true, force: true });
    s.put('AGENTS.md', Buffer.from('a\n', 'utf16le'));
    refused(/not a UTF-8 text file/);
  } finally { s.cleanup(); }
});

test('two names for one file get the line once (hard link)', () => {
  const s = setup();
  try {
    s.put('AGENTS.md', 'a\n');
    fs.linkSync(s.at('AGENTS.md'), s.at('CLAUDE.md'));
    const preview = s.preview();
    assert.deepEqual(targets(preview), [['AGENTS.md', 'append']]);
    s.apply(preview.files);
    assert.equal(s.get('CLAUDE.md'), `a\n\n${REFERENCE_LINE}\n`);
  } finally { s.cleanup(); }
});

test('a symlinked guidance file is followed inside the repository only', (t) => {
  const s = setup();
  try {
    s.put('AGENTS.md', 'a\n');
    if (!linkFile(t, s.at('AGENTS.md'), s.at('CLAUDE.md'))) return;
    assert.deepEqual(targets(s.preview()), [['AGENTS.md', 'append']]);
    fs.rmSync(s.at('CLAUDE.md'));
    fs.writeFileSync(path.join(s.base, 'secret'), 's\n');
    linkFile(t, path.join(s.base, 'secret'), s.at('CLAUDE.md'));
    assert.match(s.preview().error, /links outside the repository/);
  } finally { s.cleanup(); }
});

test('a reference previewed before instructions.md exists is added once it does', () => {
  const s = setup({ instructions: false });
  try {
    s.put('CLAUDE.md', 'team\n');
    assert.equal(s.preview().code, 'NO_INSTRUCTIONS');
    const early = referencePreview(s.project, s.folders, { instructionsPlanned: true });
    assert.deepEqual(early.files.map(f => [f.name, f.action]), [['CLAUDE.md', 'append']]);
    assert.equal(s.apply(early.files).code, 'NO_INSTRUCTIONS', 'adding stays strict');
    assert.equal(s.get('CLAUDE.md'), 'team\n');
    assert.equal(writeInstructions(s.project, s.folders, null).written, true);
    assert.deepEqual(s.apply(early.files).written, ['CLAUDE.md']);
    assert.equal(s.get('CLAUDE.md'), `team\n\n${REFERENCE_LINE}\n`);
  } finally { s.cleanup(); }
});

test('a guidance file edited between the early preview and the addition is left alone', () => {
  const s = setup({ instructions: false });
  try {
    s.put('AGENTS.md', 'team\n');
    const early = referencePreview(s.project, s.folders, { instructionsPlanned: true });
    writeInstructions(s.project, s.folders, null);
    s.put('AGENTS.md', 'team, edited\n');
    assert.equal(s.apply(early.files).code, 'CHANGED');
    assert.equal(s.get('AGENTS.md'), 'team, edited\n');
  } finally { s.cleanup(); }
});
