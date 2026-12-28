const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');

// The lock files go to a temporary home, never to the real ~/.claude/ide.
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-mcp-'));
const realHomedir = os.homedir;
os.homedir = () => home;
const { startMcpServer, shutdownMcpServer } = require('../mcp-bridge');
os.homedir = realHomedir;
test.after(() => fs.rmSync(home, { recursive: true, force: true }));

const ideDir = path.join(home, '.claude', 'ide');
const log = { info() {}, warn() {}, debug() {}, error() {} };

function accepts(port) {
  return new Promise(resolve => {
    const socket = net.connect(port, '127.0.0.1');
    socket.on('connect', () => { socket.destroy(); resolve(true); });
    socket.on('error', () => resolve(false));
  });
}

test('the server listens once started, and stops with its lock file', async () => {
  const { port, authToken } = await startMcpServer('s1', ['/p'], null, log);
  const lock = path.join(ideDir, port + '.lock');
  assert.equal(JSON.parse(fs.readFileSync(lock, 'utf8')).authToken, authToken);
  assert.equal(await accepts(port), true);
  shutdownMcpServer('s1');
  assert.equal(await accepts(port), false);
  assert.equal(fs.existsSync(lock), false);
});

test('a lock file that cannot be written leaves no server listening', async t => {
  let port;
  t.mock.method(fs, 'writeFileSync', file => {
    port = Number(path.basename(file, '.lock'));
    throw new Error('disk full');
  });
  await assert.rejects(startMcpServer('s2', ['/p'], null, log), /disk full/);
  assert.ok(port > 0);
  // Long enough for a server that was still starting.
  await new Promise(resolve => setTimeout(resolve, 100));
  assert.equal(await accepts(port), false);
  assert.deepEqual(fs.readdirSync(ideDir), []);
});
