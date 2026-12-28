const test = require('node:test');
const assert = require('node:assert/strict');

const { splitFolders, workdirDetachRefusal } = require('../public/project-folders');

const app = { path: 'C:\\src\\app', mode: 'in-place' };
const lib = { path: 'C:\\src\\lib', mode: 'in-place' };

test('the working directory is set apart from the additional folders', () => {
  assert.deepEqual(splitFolders({ defaultCwd: app.path, folders: [lib, app] }), { working: app, additional: [lib] });
  // Windows spells a path more than one way.
  assert.equal(splitFolders({ defaultCwd: 'c:/src/app/', folders: [app] }).working, app);
});

test('without one, or with one inside a folder, every folder is additional', () => {
  for (const defaultCwd of [null, 'C:\\src\\app\\web', 'C:\\Switchboard\\demo']) {
    assert.deepEqual(splitFolders({ defaultCwd, folders: [app, lib] }), { working: null, additional: [app, lib] });
  }
  assert.deepEqual(splitFolders({ defaultCwd: null }), { working: null, additional: [] });
});

test('detaching the folder that holds the working directory is refused', () => {
  for (const defaultCwd of [app.path, 'C:\\src\\app\\web']) {
    assert.match(workdirDetachRefusal({ defaultCwd, folders: [app, lib] }, app), /holds the working directory/);
  }
});

test('other folders can be detached, as can one that another folder covers', () => {
  assert.equal(workdirDetachRefusal({ defaultCwd: app.path, folders: [app, lib] }, lib), '');
  assert.equal(workdirDetachRefusal({ defaultCwd: null, folders: [app] }, app), '');
  // A sibling with the same prefix is not inside.
  assert.equal(workdirDetachRefusal({ defaultCwd: 'C:\\src\\app-two', folders: [app] }, app), '');
  const src = { path: 'C:\\src', mode: 'in-place' };
  assert.equal(workdirDetachRefusal({ defaultCwd: app.path, folders: [src, app] }, app), '');
});
