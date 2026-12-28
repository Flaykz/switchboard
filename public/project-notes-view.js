// project-notes-view.js — choosing where a project's plan and todos are kept:
// the folders on offer, the preview of the files a folder would give, and the
// reference for agents. Used by the New project dialog, and meant for any other
// place that changes the folder.
//
// The *Model and *Options functions are pure. Everything that comes from a
// repository goes through textContent, never markup.

(function (root) {
  const { referenceModel } = typeof module !== 'undefined' && module.exports
    ? require('./project-instructions-view')
    : root;

  const STATE_LABELS = {
    kept: 'already there, kept as is',
    created: 'will be created',
    later: 'created when first needed',
  };

  const baseName = (p) => String(p).replace(/[\\/]+$/, '').split(/[\\/]/).pop();

  /** Same folder, however spelled: a Windows path ignores case and bar direction. */
  function samePlace(a, b) {
    if (!a || !b) return !a && !b;
    const norm = (p) => {
      const slashed = String(p).replace(/\\/g, '/').replace(/\/+$/, '');
      return /^([a-z]:|\/\/)/i.test(slashed) ? slashed.toLowerCase() : slashed;
    };
    return norm(a) === norm(b);
  }

  /** The project folder ('' value), then the repositories attached in place. */
  function notesFolderOptions(folders) {
    const repos = folders.filter(f => f.mode === 'in-place' && f.git?.git === true);
    const names = repos.map(f => baseName(f.path));
    return [
      { value: '', label: 'Project folder' },
      ...repos.map((f, i) => ({
        value: f.path,
        label: names.indexOf(names[i]) === names.lastIndexOf(names[i]) ? names[i] : f.path,
      })),
    ];
  }

  /** The warning about other projects already using the folder, or ''. */
  function sharedNotesWarning(usedBy) {
    if (!usedBy?.length) return '';
    const names = usedBy.map(p => `"${p.name}"${p.status && p.status !== 'active' ? ` (${p.status})` : ''}`);
    const list = names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)}` : names[0];
    return names.length > 1
      ? `${list} already keep their plan and todos there. All these projects would share the same plan and todos.`
      : `${list} already keeps its plan and todos there. The two projects would share the same plan and todos.`;
  }

  /** What to say about a preview state ({ spec, loading, result }). */
  function notesPreviewModel({ spec, loading, result }) {
    const empty = { status: '', error: '', warning: '', notesDir: '', files: [] };
    if (!spec) return empty;
    if (loading) return { ...empty, status: 'Checking the folder…' };
    if (!result?.ok) return { ...empty, error: result?.error || 'Could not check the folder.' };
    return {
      ...empty,
      warning: sharedNotesWarning(result.usedBy),
      notesDir: result.notesDir || '',
      files: result.files.map(f => ({ name: f.name, state: f.state, label: STATE_LABELS[f.state] || f.state })),
    };
  }

  /** The reference as an offer: what would be added where, or why not. */
  function referenceOfferModel(reference) {
    const none = { available: false, detail: '', sections: [], files: null };
    if (!reference) return none;
    const model = referenceModel(reference);
    if (!model.preview) return { ...none, detail: model.detail };
    return { available: true, detail: model.preview.note, sections: model.preview.sections, files: model.payload };
  }

  /**
   * Loads previews one at a time as far as the caller can tell: an answer that
   * arrives after a newer load(), or after clear(), is dropped.
   */
  function createNotesPreview({ onChange, fetch = (spec) => window.api.previewNotesFolder(spec) }) {
    let request = 0;
    const state = { spec: null, loading: false, result: null };
    const set = (next) => { Object.assign(state, next); onChange(state); };
    async function load(spec) {
      const mine = ++request;
      set({ spec, loading: true, result: null });
      let result;
      try { result = await fetch(spec); } catch (err) { result = { ok: false, error: err.message }; }
      if (mine !== request) return;
      // An IPC exception answers { error } without ok.
      if (!result?.ok) result = { ok: false, error: result?.error || 'Could not check the folder.', code: result?.code };
      set({ loading: false, result });
    }
    function clear() {
      request++;
      set({ spec: null, loading: false, result: null });
    }
    return { state, load, clear };
  }

  function element(tag, className, text) {
    const el = document.createElement(tag);
    if (className) el.className = className;
    if (text !== undefined) el.textContent = text;
    return el;
  }

  /**
   * The files of a preview state, each with what happens to it.
   * onKeepInProjectFolder, when given, is offered with the shared-folder warning.
   */
  function renderNotesPreview(container, state, { onKeepInProjectFolder } = {}) {
    const model = notesPreviewModel(state);
    const children = [];
    if (model.status) children.push(element('div', 'np-help', model.status));
    if (model.error) children.push(element('div', 'notes-preview-error', model.error));
    if (model.notesDir) children.push(element('div', 'notes-preview-path mono', model.notesDir));
    for (const file of model.files) {
      const row = element('div', `notes-preview-file is-${file.state}`);
      row.append(element('span', 'mono', file.name), element('span', 'notes-preview-state', file.label));
      children.push(row);
    }
    if (model.warning) {
      const warning = element('div', 'notes-preview-warning');
      warning.setAttribute('role', 'alert');
      warning.append(element('div', '', model.warning));
      if (onKeepInProjectFolder) {
        const keep = element('button', 'np-link', 'Keep them in the project folder');
        keep.type = 'button';
        keep.onclick = onKeepInProjectFolder;
        warning.append(keep);
      }
      children.push(warning);
    }
    container.replaceChildren(...children);
  }

  /** The unticked box offering the reference, with the exact text per file. */
  function renderReferenceOption(container, reference, checked, onToggle) {
    const offer = referenceOfferModel(reference);
    if (!offer.available) {
      container.replaceChildren(...(offer.detail ? [element('div', 'np-help', offer.detail)] : []));
      return;
    }
    const label = element('label', 'ws-check');
    const box = element('input');
    box.type = 'checkbox';
    box.checked = checked;
    box.onchange = () => onToggle(box.checked);
    label.append(box, element('span', '', 'Add a reference for agents'));
    const children = [label, element('div', 'np-help', offer.detail)];
    for (const section of offer.sections) {
      children.push(element('div', 'agent-preview-label', section.label));
      children.push(element('pre', 'agent-preview-text', section.text));
    }
    container.replaceChildren(...children);
  }

  /**
   * Add the accepted reference to a project just created. Resolves null, or the
   * message to show: the project exists either way.
   */
  async function addReferenceAfterCreate(projectId, files, add = (id, shown) => window.api.addInstructionsReference(id, shown)) {
    let result;
    try { result = await add(projectId, files); } catch (err) { result = { error: err.message }; }
    if (result?.ok) return null;
    const error = (result?.error || 'Could not write the file.').replace(/\.?$/, '.');
    const partial = result?.written?.length ? `\n\nAlready modified: ${result.written.join(', ')}` : '';
    return `The reference was not added: ${error} Add it from Settings.${partial}`;
  }

  const api = {
    samePlace, notesFolderOptions, notesPreviewModel, referenceOfferModel, createNotesPreview,
    renderNotesPreview, renderReferenceOption, addReferenceAfterCreate,
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else Object.assign(root, api);
})(typeof window !== 'undefined' ? window : globalThis);
