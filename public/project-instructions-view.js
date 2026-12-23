// project-instructions-view.js — the "Agent instructions" row of a project's
// Settings tab, for a project whose notes live in a repository: the state of
// instructions.md and of the reference line, each written only after a preview.
//
// The two *Model functions are pure (and required by the tests). Everything
// shown from the repository goes through textContent, never markup.

(function (root) {
  const TEAM_NOTE = 'The file differs from what Switchboard would write. It may be your team\'s own adaptation, which updating would replace.';
  const COMMIT_NOTE = 'Nothing is committed: review and commit the change yourself.';

  /** What to show for instructions.md, and the preview its button opens. */
  function instructionsModel(status) {
    if (!status?.ok) return { detail: status?.error || 'instructions.md cannot be checked.', action: null };
    if (status.state === 'current') return { detail: 'instructions.md is up to date', action: null };
    const missing = status.state === 'missing';
    const sections = missing ? [] : [{ label: 'Current', text: status.current }];
    sections.push({ label: missing ? status.filePath : 'Proposed', text: status.proposed });
    return {
      detail: missing ? 'instructions.md is missing' : 'instructions.md differs (maybe adapted by your team)',
      action: missing ? 'Create…' : 'Update…',
      preview: {
        title: missing ? 'Create instructions.md' : 'Update instructions.md',
        note: missing ? COMMIT_NOTE : `${TEAM_NOTE} ${COMMIT_NOTE}`,
        confirm: missing ? 'Create' : 'Replace',
        sections,
      },
      payload: status.current,
    };
  }

  /** The same for the reference line in CLAUDE.md / AGENTS.md. */
  function referenceModel(reference) {
    if (!reference?.ok) return { detail: reference?.error || 'The reference cannot be checked.', action: null };
    const names = (files) => files.map(f => f.name).join(' and ');
    if (reference.done) return { detail: `Referenced in ${names(reference.files)}`, action: null };
    const changes = reference.files.filter(f => f.action !== 'done');
    return {
      detail: `Not referenced in ${names(changes)}`,
      action: 'Add reference…',
      preview: {
        title: 'Add the reference for agents',
        note: COMMIT_NOTE,
        confirm: 'Add',
        sections: changes.map(f => ({
          label: f.action === 'create' ? `Create ${f.name}` : `Add at the end of ${f.name}`,
          text: f.added.trim(),
        })),
      },
      payload: reference.files,
    };
  }

  function element(tag, className, text) {
    const el = document.createElement(tag);
    if (className) el.className = className;
    if (text !== undefined) el.textContent = text;
    return el;
  }

  /** Resolves true when the user agrees to write what is shown. */
  function confirmPreview(preview) {
    return new Promise((resolve) => {
      const overlay = element('div', 'new-session-overlay');
      const dialog = element('div', 'new-session-dialog agent-preview');
      dialog.setAttribute('role', 'dialog');
      dialog.setAttribute('aria-modal', 'true');
      dialog.appendChild(element('h3', '', preview.title));
      dialog.appendChild(element('p', 'agent-preview-note', preview.note));
      for (const section of preview.sections) {
        dialog.appendChild(element('div', 'agent-preview-label', section.label));
        dialog.appendChild(element('pre', 'agent-preview-text', section.text));
      }
      const actions = element('div', 'new-session-actions');
      const cancel = element('button', 'new-session-cancel-btn', 'Cancel');
      const ok = element('button', 'new-session-start-btn', preview.confirm);
      cancel.type = ok.type = 'button';
      actions.append(cancel, ok);
      dialog.appendChild(actions);
      overlay.appendChild(dialog);
      const onKey = (e) => { if (e.key === 'Escape') close(false); };
      function close(agreed) {
        overlay.remove();
        document.removeEventListener('keydown', onKey);
        resolve(agreed);
      }
      cancel.onclick = () => close(false);
      ok.onclick = () => close(true);
      document.addEventListener('keydown', onKey);
      document.body.appendChild(overlay);
      cancel.focus();
    });
  }

  function agentInstructionsRowHtml() {
    return `<div class="ws-row">
          <div class="ws-row-k"><b>Agent instructions</b><span>What agents follow from a plain clone.</span></div>
          <div class="ws-row-v agent-rows" id="ws-set-agents">Checking…</div>
        </div>`;
  }

  async function loadAgentInstructionsRow(project, container) {
    if (!container) return;
    // The project this element is showing: a later render may claim it.
    container.dataset.projectId = project.id;
    const showsProject = (el) => el?.dataset.projectId === project.id;
    let result;
    try { result = await window.api.getProjectInstructions(project.id); } catch (err) { result = { error: err.message }; }
    // The tab was rendered again, or for another project, while we waited.
    if (!container.isConnected || !showsProject(container)) return;
    if (!result?.ok) { container.textContent = result?.error || 'Could not check the instructions.'; return; }
    const line = (model, write) => {
      const row = element('div', 'agent-row');
      row.appendChild(element('span', 'ws-card-meta', model.detail));
      if (model.action) {
        const button = element('button', 'ws-ghost ws-ghost--sm', model.action);
        button.type = 'button';
        button.onclick = async () => {
          if (!await confirmPreview(model.preview)) return;
          const written = await write(model.payload);
          if (!written?.ok) {
            const error = written?.error || 'Could not write the file.';
            const partial = written?.written?.length ? `\n\nAlready modified: ${written.written.join(', ')}` : '';
            alert(error + partial);
          }
          // The tab may have been rendered again behind the dialog, possibly
          // for another project, whose row must be left alone.
          const current = container.isConnected ? container : document.getElementById(container.id);
          if (showsProject(current)) await loadAgentInstructionsRow(project, current);
        };
        row.appendChild(button);
      }
      return row;
    };
    container.replaceChildren(
      line(instructionsModel(result.instructions), (seen) => window.api.writeProjectInstructions(project.id, seen)),
      line(referenceModel(result.reference), (shown) => window.api.addInstructionsReference(project.id, shown)),
    );
  }

  const api = { instructionsModel, referenceModel, confirmPreview, agentInstructionsRowHtml, loadAgentInstructionsRow };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else Object.assign(root, api);
})(typeof window !== 'undefined' ? window : globalThis);
