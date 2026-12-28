const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const projects = require('../projects');

// main.js needs Electron, so only the handler is run, cut out of its source.
function treeHandler(context) {
  const source = fs.readFileSync(path.join(__dirname, '..', 'main.js'), 'utf8');
  const start = source.indexOf("ipcMain.handle('get-project-tree'");
  const end = source.indexOf("ipcMain.handle('create-project'");
  assert.ok(start >= 0 && end > start, 'handler markers');
  let handler;
  vm.runInNewContext(source.slice(start, end), {
    ...context,
    ipcMain: { handle: (_name, fn) => { handler = fn; } },
    guarded: fn => async (_event, ...args) => fn(...args),
  });
  return handler;
}

test('a fresh install, with no cached session, still lists its projects', async () => {
  const row = { id: 'p1', slug: 'first', name: 'First', root: path.join(__dirname, 'no-such-root'), status: 'active', modified: '2026-09-01T00:00:00.000Z' };
  projects.init({
    db: {
      listProjects: () => [row], listAllProjectFolders: () => [], listAllTracks: () => [], listSchedules: () => [],
      getSetting: () => null,
    },
    log: { info() {}, error() {} },
    buildProjectsFromCache: () => [],
    notifyRendererProjectsChanged() {},
  });
  const handler = treeHandler({ projects, isCachePopulated: () => false, isSearchIndexPopulated: () => false });

  const tree = await handler({}, false);
  assert.deepEqual(tree.projects.map(p => [p.name, p.sessionCount, p.lastActivity]), [['First', 0, null]]);
});
