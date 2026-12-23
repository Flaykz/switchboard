// project-notes-change-view.js — the dialog that keeps an existing project's
// plan and todos somewhere else ("Change…" and "Locate notes…"). Nothing is
// copied or moved: only the project points elsewhere.
//
// notesChangeModel is pure. Everything that comes from a repository goes
// through textContent, never markup.

(function (root) {
  const notesView = typeof module !== 'undefined' && module.exports
    ? require('./project-notes-view')
    : root;
  const { notesFolderOptions, createNotesPreview, renderNotesPreview } = notesView;

  const samePlace = (a, b) => {
    if (!a || !b) return !a && !b;
    const norm = (p) => {
      const slashed = String(p).replace(/\\/g, '/').replace(/\/+$/, '');
      return /^([a-z]:|\/\/)/i.test(slashed) ? slashed.toLowerCase() : slashed;
    };
    return norm(a) === norm(b);
  };

  /**
   * What the dialog says and allows.
   * folder: undefined (nothing chosen), null (project folder) or a path.
   * unsaved: { name, isNote } for unsaved text in the editor, or null.
   */
  function notesChangeModel({ project, folder, preview, replace = false, allowEmpty = false, discard = false, submitting = false, running = 0 }, unsaved = null) {
    const result = folder !== undefined && !preview.loading ? preview.result : null;
    const ok = !!result?.ok;
    const current = project.notesDir || null;
    const from = current || project.root;
    // Choosing the current place again is only useful to attach it again.
    const unchanged = ok && samePlace(result.notesDir, current) && !project.notesError;
    const offerReplace = ok && !!folder && !!project.notesCarrierMissing && !samePlace(result.notesDir, current);
    const replacing = offerReplace && replace;
    // Notes that are not found are not there to reuse, even at the current place.
    const needsEmpty = ok && !result.hasNotes && (!samePlace(result.notesDir, current) || !!project.notesError);
    const keepText = !!unsaved && unsaved.isNote && replacing;
    const messages = [];
    if (unchanged) messages.push('The plan and todos are already kept there.');
    if (offerReplace) {
      messages.push('The previous folder is not there. A drive that is not mounted looks the same as a moved folder: if that is the case, reconnect it instead of replacing it.');
    }
    if (ok && folder === null && current) {
      messages.push('The notes in the repository and the reference line in its CLAUDE.md / AGENTS.md stay in place.');
    }
    if (running) {
      messages.push(`${running} session${running === 1 ? ' is' : 's are'} running. Restart ${running === 1 ? 'it' : 'them'} to pick up the new folder; nothing is stopped for you.`);
    }
    if (keepText) messages.push(`The unsaved text of ${unsaved.name} is kept in the editor.`);
    return {
      messages,
      offerReplace,
      needsEmpty,
      emptyText: `No plan or todos here. The project will start empty; existing notes stay in ${from}.`,
      keepText,
      // Unsaved text that the change would leave behind: save or discard first.
      unsaved: unsaved && !keepText ? unsaved : null,
      canSubmit: ok && !submitting && !unchanged && (!needsEmpty || allowEmpty) && (!unsaved || keepText || discard),
      request: ok
        ? { folder, expected: current, ...(replacing ? { replaceMissing: true } : {}), ...(needsEmpty ? { allowEmpty } : {}) }
        : null,
    };
  }

  function element(tag, className, text) {
    const el = document.createElement(tag);
    if (className) el.className = className;
    if (text !== undefined) el.textContent = text;
    return el;
  }

  function checkbox(text, checked, onChange) {
    const label = element('label', 'ws-check');
    const box = element('input');
    box.type = 'checkbox';
    box.checked = checked;
    box.onchange = () => onChange(box.checked);
    label.append(box, element('span', '', text));
    return label;
  }

  let open = false;

  /**
   * deps: api, findProject(id), reload(), running(project), unsaved(project),
   * save() and settle(projectId, { keepText, notesDir }).
   */
  async function showNotesFolderDialog(projectId, deps) {
    if (open) return;
    open = true;
    let project;
    let folders = [];
    try {
      // What is on screen may be stale: a moved folder is only seen on reload.
      await deps.reload();
      project = deps.findProject(projectId);
      if (project) {
        let status = null;
        try { status = await deps.api.getProjectGitStatus(projectId, { force: true }); } catch {}
        folders = (project.folders || []).map(f => ({ ...f, git: status?.byPath?.[f.path] || null }));
      }
    } finally {
      if (!project) open = false;
    }
    if (!project) return;

    const form = { folder: undefined, replace: false, allowEmpty: false, discard: false, submitting: false };
    const browsed = [];
    let closed = false;
    let error = '';

    const overlay = element('div', 'add-project-overlay');
    const dialog = element('div', 'add-project-dialog ws-prompt notes-change-dialog');
    dialog.setAttribute('role', 'dialog');
    dialog.setAttribute('aria-modal', 'true');
    const now = element('div', 'np-help');
    const select = element('select', 'ws-select');
    const previewEl = element('div', 'notes-preview');
    const extraEl = element('div', 'notes-change-extra');
    const errorEl = element('div', 'add-project-error');
    const actions = element('div', 'add-project-actions');
    const cancel = element('button', 'add-project-cancel-btn', 'Cancel');
    const submitBtn = element('button', 'add-project-add-btn', 'Change');
    cancel.type = submitBtn.type = 'button';
    actions.append(cancel, submitBtn);
    dialog.append(element('h3', '', 'Plan and todos'), now, select, previewEl, extraEl, errorEl, actions);
    overlay.appendChild(dialog);

    const preview = createNotesPreview({ onChange: () => render(), fetch: (spec) => deps.api.previewNotesFolder(spec) });

    function options() {
      const repos = notesFolderOptions(folders).slice(1);
      const isCurrent = (dir) => !!project.notesDir && samePlace(dir && notesDirOf(dir), project.notesDir);
      return [
        { value: '', label: 'Choose a folder…' },
        { value: 'root', label: `Project folder${project.notesDir ? '' : ' (current)'}` },
        ...repos.map(o => ({ value: o.value, label: isCurrent(o.value) ? `${o.label} (current)` : o.label })),
        ...browsed.filter(p => !repos.some(o => o.value === p)).map(p => ({ value: p, label: p })),
        { value: 'other', label: 'Another folder…' },
      ];
    }

    const model = () => notesChangeModel(
      { project, ...form, preview: preview.state, running: deps.running(project) },
      deps.unsaved(project),
    );

    function renderOptions() {
      select.replaceChildren(...options().map(o => Object.assign(element('option', '', o.label), { value: o.value })));
      select.value = form.folder === undefined ? '' : form.folder === null ? 'root' : form.folder;
    }

    function render() {
      if (closed) return;
      const m = model();
      now.textContent = `Now in ${project.notesDir || project.root}${project.notesError ? `. ${project.notesError}` : ''}`;
      renderNotesPreview(previewEl, preview.state);
      const children = m.messages.map(text => element('div', 'np-help', text));
      if (m.offerReplace) {
        children.push(checkbox('Replace the missing folder with this one', form.replace, (v) => { form.replace = v; render(); }));
      }
      if (m.needsEmpty) {
        children.push(element('div', 'np-help', m.emptyText));
        children.push(checkbox('Start empty', form.allowEmpty, (v) => { form.allowEmpty = v; render(); }));
      }
      if (m.unsaved) {
        children.push(element('div', 'notes-preview-error', `${m.unsaved.name} has unsaved changes.`));
        const save = element('button', 'ws-ghost ws-ghost--sm', 'Save now');
        save.type = 'button';
        save.onclick = async () => {
          save.disabled = true;
          await deps.save();
          render();
        };
        children.push(save, checkbox('Discard them', form.discard, (v) => { form.discard = v; render(); }));
      }
      extraEl.replaceChildren(...children);
      errorEl.textContent = error;
      errorEl.style.display = error ? 'block' : 'none';
      select.disabled = cancel.disabled = form.submitting;
      submitBtn.disabled = !m.canSubmit;
      submitBtn.textContent = form.submitting ? 'Changing…' : 'Change';
    }

    function choose(folder) {
      // Every consent was given for another folder.
      Object.assign(form, { folder, replace: false, allowEmpty: false, discard: false });
      error = '';
      if (folder === undefined) preview.clear();
      else preview.load({ folder, projectId });
    }

    function close() {
      closed = true;
      open = false;
      preview.clear();
      overlay.remove();
      document.removeEventListener('keydown', onKey);
    }

    function onKey(e) { if (e.key === 'Escape' && !form.submitting) close(); }

    async function submit() {
      if (form.submitting) return;
      const m = model();
      if (!m.canSubmit) { render(); return; }
      if (!deps.findProject(projectId)) { close(); return; }
      form.submitting = true;
      error = '';
      render();
      let result;
      try { result = await deps.api.setProjectNotesFolder(projectId, m.request); } catch (err) { result = { error: err.message }; }
      form.submitting = false;
      if (!result?.ok) {
        const message = result?.error || 'Could not change the folder.';
        if (result?.code === 'CHANGED') {
          await deps.reload();
          const fresh = deps.findProject(projectId);
          if (!fresh) { close(); return; }
          project = fresh;
          choose(undefined);
          renderOptions();
          error = `${message} Check what is shown, then choose again.`;
        } else {
          if (result?.code === 'NO_NOTES' && form.folder !== undefined) choose(form.folder);
          error = message;
        }
        render();
        return;
      }
      // Before anything redraws: no editor or cache may keep the old files.
      if (!result.unchanged) deps.settle(projectId, { keepText: m.keepText, notesDir: result.project?.notesDir || null });
      close();
      await deps.reload();
      if (result.warnings?.length) alert(`The folder is changed, with warnings:\n\n${result.warnings.join('\n')}`);
    }

    select.onchange = async () => {
      if (select.value !== 'other') {
        choose(select.value === '' ? undefined : select.value === 'root' ? null : select.value);
        render();
        return;
      }
      const picked = await deps.api.browseFolder();
      if (closed) return;
      if (picked) { browsed.push(picked); choose(picked); }
      renderOptions();
      render();
    };
    cancel.onclick = close;
    submitBtn.onclick = submit;
    document.addEventListener('keydown', onKey);
    document.body.appendChild(overlay);
    renderOptions();
    render();
    cancel.focus();
  }

  /** The notes folder an attached folder would give, spelled like its path. */
  function notesDirOf(folder) {
    const sep = folder.includes('\\') ? '\\' : '/';
    return [folder.replace(/[\\/]+$/, ''), 'docs', 'switchboard'].join(sep);
  }

  const api = { notesChangeModel, showNotesFolderDialog };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else Object.assign(root, api);
})(typeof window !== 'undefined' ? window : globalThis);
