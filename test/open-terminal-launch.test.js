const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const { cliCommand, shellArgs, prefixError, commandLengthError } = require('../shell-profiles');

// main.js needs Electron, so only the spawn step of open-terminal is run, cut out of its source.
function launcher(shell, sessionOptions, { args = ['a prompt'], spawn } = {}) {
  const source = fs.readFileSync(path.join(__dirname, '..', 'main.js'), 'utf8');
  const handler = source.indexOf("ipcMain.handle('open-terminal'");
  const start = source.indexOf('let ptyProcess;', handler);
  const end = source.indexOf('const session = {', start);
  assert.ok(handler >= 0 && start > handler && end > start, 'open-terminal markers');
  const seen = { spawned: [], stopped: [], started: 0 };
  const context = {
    shell, sessionOptions, sessionId: 's1', projectPath: '/p', startFresh: true, isPlainTerminal: false,
    isClaudeSession: true, isWsl: false, shellExtraArgs: [], projectEnv: {}, cleanPtyEnv: {}, mainWindow: {},
    harness: { binary: 'claude', buildLaunchArgs: () => args },
    log: { error() {} }, cliCommand, shellArgs, prefixError,
    commandLengthError: (sh, command) => commandLengthError(sh, command, 'win32'),
    startMcpServer: async () => { seen.started++; return { port: 4242 }; },
    shutdownMcpServer: id => seen.stopped.push(id),
    pty: { spawn: spawn || ((file, argv, options) => { seen.spawned.push({ argv, env: options.env }); return {}; }) },
  };
  return vm.runInNewContext('(async () => {' + source.slice(start, end) + '})()', context).then(result => ({ result, ...seen }));
}

test('the prefix, the quoted arguments, customArgs and --ide form one command', async () => {
  const run = await launcher('/bin/bash', { preLaunchCmd: 'aws-vault exec p --', customArgs: '--verbose' });
  assert.equal(run.spawned[0].argv.at(-1), "aws-vault exec p -- claude 'a prompt' --verbose --ide");
  assert.equal(run.spawned[0].env.CLAUDE_CODE_SSE_PORT, '4242');
  const plain = await launcher('/bin/bash', { mcpEmulation: false });
  assert.equal(plain.spawned[0].argv.at(-1), "claude 'a prompt'");
  assert.equal(plain.started, 0);
});

test('a command that is too long is refused, and its MCP server is stopped', async () => {
  const run = await launcher('cmd.exe', {}, { args: ['x'.repeat(9000)] });
  assert.equal(run.result.ok, false);
  assert.match(run.result.error, /too long/);
  assert.deepEqual([run.started, run.stopped, run.spawned], [1, ['s1'], []]);
});

test('a NUL in the prompt, preLaunchCmd or customArgs never reaches the terminal', async () => {
  const run = await launcher('cmd.exe', { preLaunchCmd: 'set A=1\0 &&', customArgs: '--verbose\0' },
    { args: ['x & echo.>INJECTED & rem \0 tail'] });
  assert.equal(run.spawned[0].argv, '/e:on /s /c "set A=1 && claude "x & echo.>INJECTED & rem  tail" --verbose --ide"');
});

test('a failed spawn stops the MCP server too', async () => {
  const run = await launcher('/bin/bash', {}, { spawn() { throw new Error('boom'); } });
  assert.match(run.result.error, /boom/);
  assert.deepEqual(run.stopped, ['s1']);
});

test('line breaks in customArgs and preLaunchCmd are refused before anything starts', async () => {
  for (const options of [{ customArgs: 'a\nb' }, { preLaunchCmd: 'a\rb' }]) {
    const run = await launcher('/bin/bash', options);
    assert.match(run.result.error, /must not contain newlines/);
    assert.deepEqual([run.started, run.spawned], [0, []]);
  }
});

test('a pre-launch command whose quotes would turn the prompt inside out is refused', async () => {
  const refused = [
    ['cmd.exe', 'cmd /c "set A=1 && '], ['cmd.exe', 'cmd /s /c "'], ['cmd.exe', 'set "A=1 &&'],
    ['cmd.exe', 'cmd /c "C:\\my tools\\shim.cmd"'], ['cmd.exe', '"C:\\Windows\\System32\\cmd.exe" /d/c "shim.cmd"'],
    ['cmd.exe', 'set A=1 && %COMSPEC% /c "shim.cmd"'], ['cmd.exe', 'c\0md /c "shim.cmd"'],
    ['powershell.exe', 'cmd /c "'], ['pwsh.exe', '& "wrapper'],
  ];
  for (const [shell, preLaunchCmd] of refused) {
    const run = await launcher(shell, { preLaunchCmd }, { args: ['x%COMSPEC:~0,0%" &echo.>INJECTED&'] });
    assert.match(run.result?.error || '', /double quote/, preLaunchCmd);
    assert.deepEqual([run.started, run.spawned], [0, []]);
  }
  const accepted = [
    ['cmd.exe', 'aws-vault exec p --'], ['cmd.exe', 'cmd /c'], ['cmd.exe', '"C:\\my tools\\wrap.exe" --'],
    ['cmd.exe', '"C:\\Windows\\System32\\cmd.exe" /c'], ['cmd.exe', 'cmd /c "setup.bat" &&'],
    ['cmd.exe', 'set "A=1" &&'], ['powershell.exe', '$env:A="1";'], ['/bin/bash', 'cmd /c "'],
  ];
  for (const [shell, preLaunchCmd] of accepted) {
    const run = await launcher(shell, { preLaunchCmd });
    assert.equal(run.spawned.length, 1, preLaunchCmd);
  }
});
