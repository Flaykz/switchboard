// notes-path.js — where a project's note files live.
//
// Shared like plan-parser.js: the renderer loads it as a classic script, main
// requires it. This is the only place that knows a project's notes may sit
// somewhere other than its root: a 'repo' project keeps them in notesDir
// (relative to the root). Any other file name (CLAUDE.md, AGENTS.md) is not a
// note and stays at the root.

(function (root) {
  const NOTE_FILES = ['plan.md', 'plan-tracker.md', 'todos.md', 'memory.md'];

  /**
   * A note's path relative to the project root, with the separator of the
   * machine the root is on, so it matches what the Files tree lists.
   */
  function noteRelativePath(project, name) {
    if (project.storage !== 'repo' || !project.notesDir || !NOTE_FILES.includes(name)) return name;
    const sep = String(project.root).startsWith('/') ? '/' : '\\';
    const dirs = String(project.notesDir).split(/[\\/]+/).filter(part => part && part !== '.');
    return [...dirs, name].join(sep);
  }

  /** The renderer's full path to a note. Main joins with path.join instead. */
  function notesPath(project, name) {
    return project.root + '/' + noteRelativePath(project, name);
  }

  const api = { NOTE_FILES, noteRelativePath, notesPath };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else Object.assign(root, api);
})(typeof window !== 'undefined' ? window : globalThis);
