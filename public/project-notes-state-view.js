// project-notes-state-view.js — what a project's tabs say about where the plan
// and todos are: reachable, not found, or absent from the repository (another
// branch), and what has to be asked before something is added there.
//
// The *Model and *Hint functions are pure. projects-view.js draws them.

(function (root) {
  const SHOWN_NOTES = ['plan.md', 'plan-tracker.md', 'todos.md'];
  const preview = (spec) => window.api.previewNotesFolder(spec);

  /** The attached folder that carries a notesDir. */
  function notesCarrierOf(notesDir) {
    return String(notesDir).replace(/[\\/]+docs[\\/]+switchboard[\\/]*$/, '');
  }

  function absentMessage(project) {
    return `docs/switchboard is not there in ${notesCarrierOf(project.notesDir)}: you may be on another branch. Adding something creates it on this one.`;
  }

  function unverifiedMessage(project) {
    return `Could not check what is in docs/switchboard in ${notesCarrierOf(project.notesDir)}: you may be on another branch. Adding something may create it on this one.`;
  }

  /** Whether the notes folder of the repository holds something: null when it cannot be told. */
  async function probeNotes(project, look) {
    if (!project.notesDir || project.notesError) return true;
    let result;
    try { result = await look({ folder: notesCarrierOf(project.notesDir), projectId: project.id }); } catch { return null; }
    return result?.ok ? result.files.some(f => f.state === 'kept') : null;
  }

  /** True when the repository is there but holds nothing of the notes folder. */
  async function probeNotesAbsent(project, look = preview) {
    return await probeNotes(project, look) === false;
  }

  /** Whether something may be added to the notes, asking when it needs consent. */
  async function confirmNotesAdd(project, { look = preview, ask = (m) => confirm(m), tell = (m) => alert(m) } = {}) {
    if (project.notesError) { tell(project.notesError); return false; }
    const found = await probeNotes(project, look);
    if (found) return true;
    const reason = found === false ? absentMessage(project) : unverifiedMessage(project);
    return ask(`${reason}\n\nContinue?`);
  }

  /** The "Plan and todos" row of Settings. */
  function notesSettingsModel(project, absent = false) {
    const path = project.notesDir || project.root;
    if (project.notesError) return { path, state: project.notesError, warning: project.notesError };
    if (absent) return { path, state: 'docs/switchboard is not there', warning: absentMessage(project) };
    return { path, state: project.notesDir ? 'In the repository' : 'In the project folder', warning: null };
  }

  /** The block above the Files tree, or null for notes in the project folder. */
  function notesFilesModel(project, absent = false) {
    if (!project.notesDir) return null;
    const unavailable = !!project.notesError;
    return {
      path: project.notesDir,
      unavailable,
      message: project.notesError || (absent ? absentMessage(project) : ''),
      files: unavailable ? [] : SHOWN_NOTES,
    };
  }

  function filesHint(project) {
    return project.notesDir
      ? 'CLAUDE.md is the brief every session reads. plan.md, plan-tracker.md and todos.md are kept in the repository; the agent creates memory.md here when it needs it. Attached repositories are not listed here.'
      : 'CLAUDE.md is the brief every session reads. The agent creates plan.md, plan-tracker.md, todos.md and memory.md when it needs them. Attached repositories are not listed here.';
  }

  const api = { notesCarrierOf, absentMessage, probeNotesAbsent, confirmNotesAdd, notesSettingsModel, notesFilesModel, filesHint };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else Object.assign(root, api);
})(typeof window !== 'undefined' ? window : globalThis);
