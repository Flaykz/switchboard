// project-notes.js — checks on a project's notes when they live in an attached
// repository (projects.notesDir) instead of the project folder.
//
// The repository is shared content that changes under us (checkout, move,
// drive not mounted), so every read and write resolves the file again. A note
// at the project root is used as is, with no check.

const fs = require('fs');
const path = require('path');
const { noteDir } = require('./public/notes-path');

// Where notes go inside the folder that carries them.
const NOTES_SUBDIR = ['docs', 'switchboard'];

/** The notes folder of an attached folder. */
function notesDirIn(folder) {
  return path.join(folder, ...NOTES_SUBDIR);
}

/** The attached folder that carries a notesDir. */
function notesCarrier(notesDir) {
  return path.resolve(notesDir, ...NOTES_SUBDIR.map(() => '..'));
}

/** True when target is parent or somewhere under it (case-blind on Windows). */
function within(parent, target) {
  const relative = path.relative(parent, target);
  return relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative);
}

function samePath(a, b) {
  return path.relative(path.resolve(a), path.resolve(b)) === '';
}

function lstatOrNull(p) {
  try { return fs.lstatSync(p); } catch (err) {
    if (err.code === 'ENOENT') return null;
    throw err;
  }
}

/**
 * The given files of a notes folder: { name, exists, isFile }. A link or a
 * folder under a note's name exists but is not one.
 */
function notesFiles(dir, names) {
  return names.map(name => {
    const stat = lstatOrNull(path.join(dir, name));
    return { name, exists: !!stat, isFile: !!stat?.isFile() };
  });
}

/** The checkout holding dir: the closest folder with a .git entry, or null. */
function repoTop(dir) {
  for (let current = dir; ; current = path.dirname(current)) {
    if (fs.existsSync(path.join(current, '.git'))) return current;
    if (path.dirname(current) === current) return null;
  }
}

/**
 * Why the notes folder of carrier cannot be used, or null. A missing
 * docs/switchboard is fine; a missing repository is not.
 */
function notesDirError(carrier) {
  try {
    if (!fs.statSync(carrier).isDirectory()) return `the folder ${carrier} is missing`;
  } catch {
    return `the folder ${carrier} is missing`;
  }
  try {
    const realCarrier = fs.realpathSync.native(carrier);
    const top = repoTop(realCarrier);
    if (!top) return `${carrier} is not inside a git repository`;
    let current = carrier;
    for (const part of NOTES_SUBDIR) {
      current = path.join(current, part);
      const stat = lstatOrNull(current);
      if (!stat) break;
      // A junction or symlink may stay in the repository, never leave it. A
      // dangling one is refused too: writing through it would create its target.
      if (stat.isSymbolicLink()) {
        let real;
        try { real = fs.realpathSync.native(current); } catch { return `${current} is a broken link`; }
        if (!within(top, real)) return `${current} links outside the repository`;
        if (!fs.statSync(real).isDirectory()) return `${current} is not a folder`;
      } else if (!stat.isDirectory()) {
        return `${current} is not a folder`;
      }
    }
  } catch (err) {
    return err.message;
  }
  return null;
}

/**
 * Why a project's notes folder cannot be used right now, or null. Always null
 * for notes at the project root.
 */
function notesError(project, folders) {
  if (!project.notesDir) return null;
  const carrier = notesCarrier(project.notesDir);
  const reason = folders.some(f => samePath(f.path, carrier))
    ? notesDirError(carrier)
    : `${carrier} is not attached to this project`;
  return reason ? `Notes not found: ${reason}` : null;
}

/**
 * Where a note is. { filePath, dir } (dir null for a note at the root), or
 * { error } when the repository that should hold it cannot be used.
 */
function resolveNote(project, folders, name) {
  const dir = noteDir(project, name);
  if (!dir) return { filePath: path.join(project.root, name), dir: null };
  return resolveShared(project, folders, name);
}

/**
 * resolveNote for any file kept in the repository's notes folder
 * (instructions.md is not a note, but takes the same checks).
 */
function resolveShared(project, folders, name) {
  const dir = project.notesDir;
  const filePath = path.join(dir, name);
  const fail = (reason) => ({ error: `Notes not found: ${reason}`, filePath });
  const error = notesError(project, folders);
  if (error) return { error, filePath };
  try {
    const stat = lstatOrNull(filePath);
    // A committed symlink could point anywhere on the machine.
    if (stat && !stat.isFile()) return fail(`${filePath} is not a regular file`);
  } catch (err) {
    return fail(err.message);
  }
  return { filePath, dir };
}

/**
 * resolveNote for a write: makes docs/switchboard on the first one. Folder by
 * folder, so a repository that just vanished is never recreated.
 */
function prepareNoteWrite(project, folders, name, resolve = resolveNote) {
  const note = resolve(project, folders, name);
  if (note.error || !note.dir) return note;
  try {
    let current = notesCarrier(note.dir);
    for (const part of NOTES_SUBDIR) {
      current = path.join(current, part);
      try { fs.mkdirSync(current); } catch (err) { if (err.code !== 'EEXIST') throw err; }
    }
  } catch (err) {
    return { error: `Could not create ${note.dir}: ${err.message}`, filePath: note.filePath };
  }
  return resolve(project, folders, name);
}

/** prepareNoteWrite for any file of the repository's notes folder. */
function prepareSharedWrite(project, folders, name) {
  return prepareNoteWrite(project, folders, name, resolveShared);
}

module.exports = { notesFiles, notesDirIn, notesCarrier, notesDirError, notesError, resolveNote, prepareNoteWrite, resolveShared, prepareSharedWrite, repoTop, within, samePath };
