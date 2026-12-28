// notes-path.js — where a project's note files live.
//
// Shared like plan-parser.js: the renderer loads it as a classic script, main
// requires it. This is the only place that knows a project's notes may sit
// outside its root: plan.md, plan-tracker.md and todos.md follow notesDir (an
// absolute path) when it is set. memory.md and any other file name (CLAUDE.md,
// AGENTS.md) stay at the root.

(function (root) {
  const NOTE_FILES = ['plan.md', 'plan-tracker.md', 'todos.md', 'memory.md'];
  const NOTES_DIR_FILES = ['plan.md', 'plan-tracker.md', 'todos.md'];

  /** The folder outside the root that holds this file, or null. */
  function noteDir(project, name) {
    return project.notesDir && NOTES_DIR_FILES.includes(name) ? project.notesDir : null;
  }

  /**
   * How the Files tab names a note: the bare name at the root, as its tree
   * lists it, or the full path for a note kept in notesDir.
   */
  function noteEntry(project, name) {
    const dir = noteDir(project, name);
    if (!dir) return name;
    return dir + (dir.startsWith('/') ? '/' : '\\') + name;
  }

  /** The renderer's full path to a note. Main joins with path.join instead. */
  function notesPath(project, name) {
    return noteDir(project, name) ? noteEntry(project, name) : project.root + '/' + name;
  }

  const api = { NOTE_FILES, noteDir, noteEntry, notesPath };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else Object.assign(root, api);
})(typeof window !== 'undefined' ? window : globalThis);
