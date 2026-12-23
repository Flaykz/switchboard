const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { quoteArgForShell, quoteArgvForShell, shellArgs } = require('../shell-profiles');
const claude = require('../harnesses/claude');

test('PowerShell quoting doubles every character that closes a single-quoted string', () => {
  for (const q of ["'", '\u2018', '\u2019', '\u201a', '\u201b']) {
    assert.equal(quoteArgForShell('pwsh.exe', `a${q}b`), `'a${q}${q}b'`);
    assert.equal(quoteArgForShell('powershell.exe', `a${q}b`), `'a${q}${q}b'`);
  }
  // Typographic double quotes are ordinary characters there.
  assert.equal(quoteArgForShell('pwsh.exe', '\u201cx\u201d "y"'), '\'\u201cx\u201d "y"\'');
});

test('Windows PowerShell 5.1 gets double quotes escaped for the native command line', () => {
  const q = value => quoteArgForShell('powershell.exe', value);
  assert.equal(q('do a b" --flag "c d'), `'do a b\\" --flag \\"c d'`);
  assert.equal(q('a \\" b'), `'a \\\\\\" b'`);
  assert.equal(q('C:\\a b\\'), `'C:\\a b\\\\'`);
  assert.equal(q('C:\\a\\'), `'C:\\a\\'`);
  assert.equal(q('x" --flag "y'), `'x" --flag "y'`);
  assert.equal(q('x" --flag'), `'x" --flag"'`);
});

test('fish and Nushell use their own escapes', () => {
  assert.equal(quoteArgForShell('/usr/bin/fish', "\\'; id; '"), `'\\\\\\'; id; \\''`);
  assert.equal(quoteArgForShell('/usr/bin/nu', `a'b"c\\`), `"a'b\\"c\\\\"`);
  assert.equal(quoteArgForShell('/bin/zsh', "a'b\\"), `'a'\\''b\\'`);
});

test('cmd.exe quoting keeps quotes paired and never leaves a variable reference', () => {
  assert.equal(quoteArgForShell('cmd.exe', 'a" & b'), '"a"" & b"');
  assert.equal(quoteArgForShell('cmd.exe', 'a\\"b\\'), '"a\\\\""b\\\\"');
  assert.equal(quoteArgForShell('cmd.exe', 'a\r\nb\nc\rd'), '"a b c d"');
  assert.equal(quoteArgForShell('cmd.exe', '%A:b=%&'), '"%%cd:~,%A:b=%%cd:~,%&"');
});

test('only cmd.exe gets its command as a raw command line', () => {
  assert.equal(shellArgs('C:\\Windows\\System32\\cmd.exe', 'node "a b"'), '/e:on /s /c "node "a b""');
  assert.deepEqual(shellArgs('cmd.exe', undefined), []);
  assert.deepEqual(shellArgs('/bin/tcsh', 'x'), ['/C', 'x']);
});

test('a WSL command bypasses the distribution default shell', () => {
  assert.deepEqual(shellArgs('wsl.exe', 'claude', ['-d', 'Ubuntu']),
    ['-d', 'Ubuntu', '--exec', 'bash', '-l', '-i', '-c', 'claude']);
});

// --- Round trips through the real shells: the payloads only create a marker file ---

const system32 = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32');
const available = file => !spawnSync(file, ['-NoProfile', '-Command', 'exit 0'], { timeout: 30000 }).error;
const shells = [
  ['powershell.exe', path.join(system32, 'WindowsPowerShell', 'v1.0', 'powershell.exe')],
  ['pwsh', 'pwsh'],
];

function workspace(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-quoting-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(dir, 'argv.js'),
    "require('fs').appendFileSync(process.env.SB_ARGV || 'argv.jsonl', JSON.stringify(process.argv.slice(2)) + '\\n');");
  return {
    dir,
    injected: () => fs.existsSync(path.join(dir, 'INJECTED')),
    argv: () => fs.readFileSync(path.join(dir, 'argv.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line)),
  };
}

for (const [name, file] of shells) {
  test(`${name}: a hostile first prompt reaches the CLI as one intact argument`, t => {
    if (!available(file)) return t.skip(`${name} is not installed`);
    const ws = workspace(t);
    const attack = 'node -e "require(\'fs\').writeFileSync(\'INJECTED\',\'\')"';
    const items = [
      ...['\'', '\u2018', '\u2019', '\u201a', '\u201b'].map(q => `Fix it${q}; New-Item INJECTED; #`),
      'Fix the" --dangerously-skip-permissions "login page',
      'Fix the\\" --dangerously-skip-permissions \\"login page\\',
      'x\u0085y" --INJ "z',
      '\uFEFF" --INJ "x',
      '$(New-Item INJECTED) `n $env:PATH %PATH% ; & | "quoted"',
      `L\u2019\u00e9cran d\u2019accueil \u00ab ${attack} \u00bb`,
    ];
    const argvs = items.map(item => claude.buildLaunchArgs({
      sessionId: 'abc', isNew: true,
      options: { initialPrompt: `Work on this phase.\n\nPhase: ${item}\n\nOpen items:\n- ${item}` },
    }));
    const command = argvs.map(argv => `node argv.js ${quoteArgvForShell(file, argv)}`).join('; ');
    const args = shellArgs(file, command);
    const result = spawnSync(file, ['-NoProfile', ...args], { cwd: ws.dir, encoding: 'utf8', timeout: 60000 });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(ws.injected(), false);
    assert.deepEqual(ws.argv(), argvs);
  });
}


// Same path as the application: shellArgs, then node-pty. In a child process,
// because node-pty keeps handles open on Windows after its shell has exited.
const ptyHost = `
  const { pty, shell, dir, jobs } = JSON.parse(require('fs').readFileSync(0, 'utf8'));
  const { spawn } = require(pty);
  Promise.all(jobs.map(({ args, out }) => new Promise(resolve => {
    const child = spawn(shell, args, { cols: 200, rows: 30, cwd: dir, env: { ...process.env, SB_ARGV: out } });
    child.onExit(({ exitCode }) => resolve(exitCode));
  }))).then(codes => process.stdout.write(JSON.stringify(codes), () => process.exit(0)));
`;

// Runs each command in the shell and returns the argv that argv.js received.
function argvThroughPty(ws, shell, commands) {
  for (const file of fs.readdirSync(ws.dir)) if (/^argv-/.test(file)) fs.rmSync(path.join(ws.dir, file));
  const jobs = commands.map((command, i) => ({ args: shellArgs(shell, command), out: path.join(ws.dir, 'argv-' + i + '.json') }));
  const result = spawnSync(process.execPath, ['-e', ptyHost], {
    input: JSON.stringify({ pty: require.resolve('node-pty'), shell, dir: ws.dir, jobs }), encoding: 'utf8', timeout: 90000,
  });
  assert.equal(result.status, 0, String(result.error || '') + result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), jobs.map(() => 0));
  return jobs.map(job => JSON.parse(fs.readFileSync(job.out, 'utf8')));
}

function hasPty() {
  try { require('node-pty'); return true; } catch { return false; }
}

test('cmd.exe through node-pty: every value arrives as one exact argument, even through a .cmd shim', t => {
  if (process.platform !== 'win32') return t.skip('Windows only');
  const cmd = path.join(system32, 'cmd.exe');
  if (!fs.existsSync(cmd)) return t.skip('cmd.exe is not available');
  if (!hasPty()) return t.skip('node-pty is not available');
  const ws = workspace(t);
  fs.writeFileSync(path.join(ws.dir, 'shim.cmd'), '@node argv.js %*\r\n');
  const values = [
    'hello" x --INJ y',
    'hello" --INJ "y',
    'x" & echo 1 > INJECTED & "y',
    'x" & echo 1 > INJECTED & rem',
    '%COMSPEC:cmd.exe=%& echo 1 > INJECTED',
    'x" %COMSPEC:cmd.exe=%& echo 1 > INJECTED & "y',
    '%PATH% 100% ^ | < > ( ) !PATH! \u00e9\u2019',
    'C:\\a b\\', 'a\\" --INJ \\\\"b\\\\', '"', '""', '',
  ];
  const lines = 'one\r\ntwo\nthree\r& echo 1 > INJECTED';
  for (const target of ['node argv.js', '.\\shim.cmd']) {
    const argvs = [...values, lines].map(value => ['--first', value, '--last']);
    const seen = argvThroughPty(ws, cmd, argvs.map(argv => target + ' ' + quoteArgvForShell(cmd, argv)));
    assert.equal(ws.injected(), false, target);
    assert.deepEqual(seen, [
      ...argvs.slice(0, -1),
      ['--first', 'one two three & echo 1 > INJECTED', '--last'],
    ], target);
  }

  // A raw prefix and a quoted executable, as preLaunchCmd and tasks produce them.
  assert.deepEqual(argvThroughPty(ws, cmd, [
    'set "SB_X=1" && ' + quoteArgvForShell(cmd, [process.execPath, 'argv.js', 'a" --INJ "b']),
  ]), [['a" --INJ "b']]);
});

test('Windows PowerShell through node-pty: .NET whitespace cannot split a value', t => {
  const file = shells[0][1];
  if (!available(file)) return t.skip('powershell.exe is not installed');
  if (!hasPty()) return t.skip('node-pty is not available');
  const values = ['x\u0085y" --INJ "z', '\uFEFF" --INJ "x', 'hello" --INJ "y z'];
  const seen = argvThroughPty(workspace(t), file, values.map(value => 'node argv.js ' + quoteArgvForShell(file, [value, '--last'])));
  // PowerShell does not wrap the second one: its quotes are lost, not split.
  assert.deepEqual(seen, [[values[0], '--last'], [values[1].replace(/"/g, ''), '--last'], [values[2], '--last']]);
});
