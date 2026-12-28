// project-folders.js — a project's attached folders as the renderer reads them:
// which one is the working directory, and which are additional. Pure.

(function (root) {
  const norm = (p) => {
    const slashed = String(p || '').replace(/\\/g, '/').replace(/\/+$/, '');
    return /^([a-z]:|\/\/)/i.test(slashed) ? slashed.toLowerCase() : slashed;
  };
  const holds = (folderPath, cwd) => norm(cwd) === norm(folderPath) || norm(cwd).startsWith(norm(folderPath) + '/');

  /**
   * { working, additional }. working is the folder that is the working
   * directory itself; null without one, or when it is only inside a folder.
   */
  function splitFolders(project) {
    const folders = project.folders || [];
    const working = (project.defaultCwd && folders.find(f => norm(f.path) === norm(project.defaultCwd))) || null;
    return { working, additional: folders.filter(f => f !== working) };
  }

  /**
   * Why detaching this folder is bound to be refused, or '': it holds the
   * working directory and no other attached folder does. The main process has
   * the last word, on real paths.
   */
  function workdirDetachRefusal(project, folder) {
    const cwd = project.defaultCwd;
    if (!cwd || !holds(folder.path, cwd)) return '';
    if ((project.folders || []).some(f => f !== folder && norm(f.path) !== norm(folder.path) && holds(f.path, cwd))) return '';
    return `${folder.path} holds the working directory of this project, so it cannot be detached or removed. Choose another working directory, or the project folder, first.`;
  }

  const api = { splitFolders, workdirDetachRefusal };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else Object.assign(root, api);
})(typeof window !== 'undefined' ? window : globalThis);
