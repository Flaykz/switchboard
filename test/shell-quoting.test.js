const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { quoteArgForShell, quoteArgvForShell, shellArgs, cliCommand, commandLengthError } = require('../shell-profiles');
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
  // One shell at a time: ptys exiting together crashed node-pty 1.1.0 natively on Windows.
  // package.json pins a fixed beta, but the tests gain nothing from relying on it.
  (async () => {
    const codes = [];
    for (const { args, out } of jobs) {
      codes.push(await new Promise(resolve => {
        const child = spawn(shell, args, { cols: 200, rows: 30, cwd: dir, env: { ...process.env, SB_ARGV: out } });
        child.onExit(({ exitCode }) => resolve(exitCode));
      }));
    }
    process.stdout.write(JSON.stringify(codes), () => process.exit(0));
  })();
`;

// Runs each command in the shell and returns, for each, every argv that it printed.
function argvsThroughPty(ws, shell, commands) {
  for (const file of fs.readdirSync(ws.dir)) if (/^argv-/.test(file)) fs.rmSync(path.join(ws.dir, file));
  const jobs = commands.map((command, i) => ({ args: shellArgs(shell, command), out: path.join(ws.dir, 'argv-' + i + '.json') }));
  const result = spawnSync(process.execPath, ['-e', ptyHost], {
    input: JSON.stringify({ pty: require.resolve('node-pty'), shell, dir: ws.dir, jobs }), encoding: 'utf8', timeout: 90000,
  });
  assert.equal(result.status, 0, String(result.error || '') + result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), jobs.map(() => 0));
  return jobs.map(job => fs.readFileSync(job.out, 'utf8').trim().split('\n').map(line => JSON.parse(line)));
}
const argvThroughPty = (ws, shell, commands) => argvsThroughPty(ws, shell, commands).map(([argv]) => argv);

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

// --- cliCommand: the whole line, for a target that the shell resolves itself ---

test('cliCommand leaves the line of other shells as it was', () => {
  const argv = ['--session-id', 'abc', "it's \"fine\"\n$(id) %PATH%", ''];
  for (const shell of ['/bin/bash', '/bin/zsh', '/bin/sh', '/usr/bin/fish', '/usr/bin/nu', 'wsl.exe', '/bin/tcsh', 'C:/Program Files/Git/bin/bash.exe']) {
    assert.equal(cliCommand(shell, 'claude', argv), 'claude ' + quoteArgvForShell(shell, argv));
    assert.equal(cliCommand(shell, 'claude', argv, { prefix: 'aws-vault exec p --', suffix: "--settings '{}' --ide" }),
      'aws-vault exec p -- claude ' + quoteArgvForShell(shell, argv) + " --settings '{}' --ide");
    assert.equal(cliCommand(shell, 'codex', []), 'codex');
  }
});

test('cliCommand never leaves a double quote inside a cmd.exe argument', () => {
  const values = ['say "hi --flag', '"', '""', 'a\\"', 'x" & echo 1 & "y', 'C:\\a b\\', ''];
  for (const value of values) {
    const line = cliCommand('C:\\Windows\\System32\\cmd.exe', 'claude', [value]);
    assert.match(line, /^claude "[^"]*"$/);
  }
  assert.equal(cliCommand('cmd.exe', 'claude', ['say "hi --flag'], { prefix: 'set "A=1" &&', suffix: '--ide' }),
    'set "A=1" && claude "say \'hi --flag" --ide');
});

const onWindows = { platform: 'win32' };
const UNKNOWN_PREFIXES = [
  "$w='.\\shim.cmd'; & $w",
  '& "$PWD\\shim.cmd"',
  '& $PWD\\shim.cmd',
  '& (Resolve-Path .\\shim.cmd)',
  '$x=(1); Set-Alias sbcli .\\shim.cmd;',
  "(echo 'Set-Alias sbcli .\\shim.cmd') | Invoke-Expression;",
  '. .\\shim.cmd',
  'cmd /c .\\shim.cmd',
  'cmd /c call .\\shim.cmd',
  "$env:A=$(Set-Alias sbcli .\\shim.cmd); sbcli",
  '$env:A="$(Set-Alias sbcli .\\shim.cmd)"; sbcli',
  "$PSNativeCommandArgumentPassing='Standard'; & .\\shim.cmd",
];

test('cliCommand only looks up a command behind a PowerShell prefix that it fully understands', () => {
  const looked = prefix => [...cliCommand('powershell.exe', 'claude', ['x'], { prefix, ...onWindows }).matchAll(/Get-Command '(.*?)'/g)].map(m => m[1]);
  assert.deepEqual(looked(''), ['claude']);
  assert.deepEqual(looked("$env:A='x;y'; $env:B = \"z\";"), ['claude']);
  assert.deepEqual(looked('aws-vault exec profile --'), ['aws-vault', 'claude']);
  assert.deepEqual(looked("$env:A='1'; C:\\tools\\wrap.exe --"), ['C:\\tools\\wrap.exe', 'claude']);
  for (const prefix of [...UNKNOWN_PREFIXES, '(&mise activate pwsh) | Out-String | Invoke-Expression;', 'Set-Alias claude .\\shim.cmd &&',
    '& "C:\\my tools\\wrap.cmd" --', '. .\\shim.cmd --', 'wrap; x --', 'wrap | x --', "$env:A='a\u2019; x;'; wrap --", '$env:A=wrap;', '{']) {
    assert.deepEqual(looked(prefix), [], prefix);
    const line = cliCommand('pwsh', 'claude', ['say "hi"'], { prefix, ...onWindows });
    assert.ok(line.startsWith(prefix + " claude $($PSNativeCommandArgumentPassing = 'Legacy'; '\"say 'hi'\"')".replace("'hi'", "''hi''")), line);
  }
  const line = cliCommand('pwsh', 'claude', ['x'], { prefix: "$env:PATH='C:\\new'; wrap --", ...onWindows });
  assert.ok(line.startsWith("$env:PATH='C:\\new';\n"), 'statements run before the lookup');
  assert.equal(line.split('C:\\new').length, 2, 'and only once');
});

test('PowerShell outside Windows keeps the plain command', () => {
  for (const platform of ['darwin', 'linux']) {
    assert.equal(cliCommand('/usr/local/bin/pwsh', 'claude', ['--session-id', "it's 100%\n\"x\""], { prefix: 'wrap --', suffix: '--ide', platform }),
      "wrap -- claude '--session-id' 'it''s 100%\n\"x\"' --ide");
  }
});

test('a NUL never reaches the terminal', () => {
  for (const shell of ['cmd.exe', 'powershell.exe', 'pwsh', '/bin/bash', '/usr/bin/fish', '/usr/bin/nu', 'wsl.exe', '/bin/tcsh']) {
    assert.equal(quoteArgForShell(shell, 'a\0b\0'), quoteArgForShell(shell, 'ab'));
    for (const platform of ['win32', 'linux']) {
      assert.equal(cliCommand(shell, 'claude', ['a\0b'], { prefix: 'p\0 --', suffix: '--i\0de', platform }),
        cliCommand(shell, 'claude', ['ab'], { prefix: 'p --', suffix: '--ide', platform }));
    }
    assert.deepEqual(shellArgs(shell, 'a\0b', ['c\0d']), shellArgs(shell, 'ab', ['cd']));
  }
});

test('PowerShell carries a long prompt once', () => {
  for (const shell of ['powershell.exe', 'pwsh']) {
    const prompt = 'say "hi" 100%\nnow '.repeat(1600); // 28800 characters, 3200 of them quotes
    const command = cliCommand(shell, 'claude', ['--session-id', 's', prompt], { suffix: '--ide', ...onWindows });
    assert.ok(command.length < prompt.length + 1500, String(command.length));
    assert.equal(commandLengthError(shell, cliCommand(shell, 'claude', ['x '.repeat(15200)], onWindows), 'win32'), null);
  }
});

test('a command longer than the shell accepts is refused with a clear message', () => {
  const git = 'C:\\Program Files\\Git\\bin\\bash.exe';
  for (const shell of ['C:\\Windows\\System32\\cmd.exe', git]) {
    assert.equal(commandLengthError(shell, 'x'.repeat(8000), 'win32'), null);
    assert.match(commandLengthError(shell, 'x'.repeat(8001), 'win32'), /too long for (cmd|bash)\.exe, which accepts about 8000 characters.* Remove 1 characters/);
  }
  assert.equal(commandLengthError('powershell.exe', 'x'.repeat(32000), 'win32'), null);
  assert.match(commandLengthError('powershell.exe', '"'.repeat(16001), 'win32'), /too long/);
  assert.equal(commandLengthError('/bin/bash', 'x'.repeat(100000), 'linux'), null);
  assert.equal(commandLengthError('wsl.exe', 'x'.repeat(10000), 'win32'), null);
});

// Prints its arguments as CommandLineToArgvW splits them, the parser of many native programs.
const WIN32_ARGV = [
  'using System;using System.IO;using System.Text;using System.Runtime.InteropServices;',
  'class P{',
  '[DllImport("shell32.dll",CharSet=CharSet.Unicode)]static extern IntPtr CommandLineToArgvW(string s,out int n);',
  '[DllImport("kernel32.dll",CharSet=CharSet.Unicode)]static extern IntPtr GetCommandLineW();',
  'static void Main(){int n;IntPtr p=CommandLineToArgvW(Marshal.PtrToStringUni(GetCommandLineW()),out n);var sb=new StringBuilder("[");',
  'for(int i=1;i<n;i++){if(i>1)sb.Append(",");sb.Append("\\"");',
  'foreach(char c in Marshal.PtrToStringUni(Marshal.ReadIntPtr(p,i*IntPtr.Size)))sb.Append("\\\\u"+((int)c).ToString("x4"));sb.Append("\\"");}',
  'File.AppendAllText(Environment.GetEnvironmentVariable("SB_ARGV"),sb+"]\\n");}}',
].join('\n');

const noNul = v => v.replace(/\0/g, '');
const noQuotes = v => noNul(v).replace(/"/g, "'");
const oneLine = v => noQuotes(v).replace(/\r\n?|\n/g, ' ');
const HOSTILE = [
  'say "hi --flag',
  'x" a"" --flag "" b"',
  'a&echo.>INJECTED',
  'x %CMDCMDLINE:~-1%&echo.>INJECTED&rem ',
  '"&echo.>INJECTED&"',
  'x" & echo 1 > INJECTED & "y',
  '\u2019; New-Item INJECTED; #',
  'one\r\ntwo "three"\n& echo.>INJECTED',
  '-c tui.title=["a","b"] 100% ^ | < > ! ` $(New-Item INJECTED)',
  'C:\\a b\\',
  'x & echo.>INJECTED & rem \0 tail',
];

// [name, shell, setup, argument expected by an executable]
const cliShells = [
  ['cmd.exe', path.join(system32, 'cmd.exe'), '', oneLine],
  ['powershell.exe', shells[0][1], '', v => (v.startsWith('x" a""') || v.startsWith('x" &') ? noQuotes(v) : noNul(v))],
  ['pwsh', 'pwsh', '', noNul],
  ['pwsh, Standard', 'pwsh', "$PSNativeCommandArgumentPassing='Standard'", noNul],
  ['pwsh, Legacy', 'pwsh', "$PSNativeCommandArgumentPassing='Legacy'", noQuotes],
];

for (const [name, shell, setup, forExe] of cliShells) {
  test(`cliCommand through node-pty, ${name}: a prompt stays one argument for an executable and a .cmd shim`, t => {
    if (process.platform !== 'win32') return t.skip('Windows only');
    const isCmd = name === 'cmd.exe';
    if (!isCmd && !available(shell)) return t.skip(name + ' is not installed');
    if (!hasPty()) return t.skip('node-pty is not available');
    const file = shell === 'pwsh' ? spawnSync('where.exe', ['pwsh'], { encoding: 'utf8' }).stdout.split(/\r?\n/)[0] : shell;
    const ws = workspace(t);
    fs.writeFileSync(path.join(ws.dir, 'shim.cmd'), '@node argv.js %*\r\n');
    fs.writeFileSync(path.join(ws.dir, 'sbshim.cmd'), '@node argv.js %*\r\n');
    fs.writeFileSync(path.join(ws.dir, 'cli.ps1'), '& node argv.js $args\r\n');
    const csc = path.join(process.env.SystemRoot || 'C:\\Windows', 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe');
    fs.writeFileSync(path.join(ws.dir, 'win32argv.cs'), WIN32_ARGV);
    const compiled = fs.existsSync(csc)
      && spawnSync(csc, ['/nologo', '/out:win32argv.exe', 'win32argv.cs'], { cwd: ws.dir, timeout: 60000 }).status === 0;
    if (!compiled) t.diagnostic('no C# compiler: CommandLineToArgvW not covered');

    // One terminal per target: the commands of a target run one after the other in it.
    const targets = {};
    const add = (target, label, command, want) => (targets[target] ??= []).push({ label, command, want });
    // setup stands for the user's PowerShell profile.
    const cli = (binary, argv, options = {}, profile = '') =>
      [setup, profile, cliCommand(file, binary, argv, options)].filter(Boolean).join('\n');
    for (const value of HOSTILE) {
      add('exe', 'node ' + value, cli('node', ['argv.js', value, 'END']), [forExe(value), 'END']);
      add('shim', 'shim ' + value, cli('.\\shim.cmd', [value, 'END']), [oneLine(value), 'END']);
      if (compiled) add('win32', 'win32 ' + value, cli('.\\win32argv.exe', [value, 'END']), [forExe(value), 'END']);
    }
    const attack = HOSTILE[2];
    const expand = 'x %CMDCMDLINE:~-1%&echo.>INJECTED&rem 100% ';
    if (isCmd) {
      // Each of these makes cmd.exe expand %variables% once more.
      for (const [label, options] of [
        ['call', { prefix: 'call' }], ['cmd /c', { prefix: 'cmd /c' }], ['cmd /c call', { prefix: 'set A=1&& cmd /c call' }],
        ['pipe', { suffix: '| findstr x' }],
      ]) add('wrapped', label, cli('.\\shim.cmd', [expand, attack], options), [expand, attack]);
      add('wrapped', 'call before', cli('.\\shim.cmd', [expand, attack], { prefix: 'call set A=1&&' }), [expand, attack]);
    }
    if (!isCmd) {
      add('exe', 'comment suffix', cli('node', ['argv.js', 'a "b', 'END'], { suffix: '--ide # note' }), [forExe('a "b'), 'END', '--ide']);
      add('exe', 'strict profile', cli('node', ['argv.js', 'a "b', 'END'], {}, 'Set-StrictMode -Version Latest'), [forExe('a "b'), 'END']);
      add('wrapped', 'comment suffix', cli('.\\shim.cmd', ['a b', 'END'], { suffix: '--ide # note' }), ['a b', 'END', '--ide']);
      add('wrapped', 'alias', cli('sbtest', [attack, 'END'], {}, 'Set-Alias sbtest2 .\\shim.cmd; Set-Alias sbtest sbtest2'), [attack, 'END']);
      for (const prefix of UNKNOWN_PREFIXES) {
        // The binary is an argument of the shim, except where the prefix makes it an alias.
        const argv = [attack, expand, 'say "hi', 'END'];
        add('prefix', prefix, cli('sbcli', argv, { prefix }), [...(/Set-Alias.*;$/.test(prefix) ? [] : ['sbcli']), ...argv.map(noQuotes)]);
      }
      if (shell === 'pwsh') add('prefix', 'alias &&', cli('sbcli', [attack], { prefix: 'Set-Alias sbcli .\\shim.cmd &&' }), [attack]);
      // Commands that hide the executable of the same name.
      const hide = body => cli('node', [attack, expand, 'say "hi', 'END'], {}, body);
      add('hidden', 'function', hide('function node { & .\\shim.cmd @args }'), [attack, expand, "say 'hi", 'END']);
      add('hidden', 'function to an executable', cli('sbf', ['argv.js', 'a "b & c'], {}, 'function sbf { & node.exe @args }'), ["a 'b & c"]);
      // A .ps1 gets the exact form, and a wrapper too when it and the CLI are executables.
      add('exe', 'ps1', cli('.\\cli.ps1', ['a "b', 'END']), [forExe('a "b'), 'END']);
      add('exe', 'wrapper', cli('node', ['a 100%\n"b'], { prefix: 'node argv.js --' }), ['--', 'node', forExe('a 100%\n"b')]);
      add('exe', 'wrapper of a shim', cli('sbshim', ['a 100%\n"b'], { prefix: 'node argv.js --' }, '$env:PATH="$PWD;$env:PATH"'), ['--', 'sbshim', "a 100%%cd:~,% 'b"]);
    }
    const names = Object.keys(targets);
    const seen = argvsThroughPty(ws, file, names.map(target => targets[target].map(job => job.command).join(isCmd ? ' & ' : '\n')));
    assert.equal(ws.injected(), false);
    names.forEach((target, i) => {
      targets[target].forEach((job, j) => assert.deepEqual(seen[i][j], job.want, job.label));
      assert.equal(seen[i].length, targets[target].length, target);
    });
  });
}
