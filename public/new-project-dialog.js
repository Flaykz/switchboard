// new-project-dialog.js — the New project window. A project is made from the
// folder its sessions work in: that comes first, then the name, then any other
// folder. On the left the form, on the right what Create will make.
//
// proposedName, defaultNotesFolder, attachChecked and the two session labels
// are pure. The notes folder itself is drawn by project-notes-view.js.

(function (root) {
  function slugifyClient(name) {
    let slug = String(name || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
    if (slug.length > 60) slug = slug.slice(0, 60).replace(/-+$/g, '');
    return slug || 'project';
  }

  /**
   * What the Name field holds after the working directory changes: a name the
   * user typed stays, a proposed one follows the folder.
   */
  function proposedName({ name, typed, workingDirectory }) {
    if (typed) return name;
    const base = String(workingDirectory || '').split(/[\\/]/).filter(Boolean).pop() || '';
    // A drive root names nothing.
    return /^[a-z]:$/i.test(base) ? '' : base;
  }

  /**
   * Where the plan and todos go unless the user chooses: the working directory
   * when it is a repository used as it is, else the project folder ('').
   * notesRefused is set on a folder whose preview refused it.
   */
  function defaultNotesFolder(working) {
    return working && working.mode === 'in-place' && working.git?.git === true && !working.notesRefused
      ? working.path : '';
  }

  /**
   * Whether the existing sessions of the working directory are to be attached:
   * the user's choice, else yes only when the dialog was opened to attach them
   * and still shows the directory it was opened with.
   */
  function attachChecked({ choice, attachSessions, atOrigin }) {
    return choice ?? !!(attachSessions && atOrigin);
  }

  function attachLabel(count) {
    return count === 1 ? 'Attach the existing session' : `Attach the ${count} existing sessions`;
  }

  /** What is said about the sessions other projects already have, or ''. */
  function elsewhereNote(count) {
    if (!count) return '';
    return count === 1
      ? '1 session of another project stays where it is.'
      : `${count} sessions of other projects stay where they are.`;
  }

  /**
   * Pass `workingDirectory` and `folders` to open with them already set,
   * `name` for a name that is not to follow the working directory, and
   * `attachSessions` to have that directory's sessions ticked for attaching.
   */
  async function showNewProjectDialog({ name: initialName = '', workingDirectory: initialWorkdir = '', folders: initialFolders = [], attachSessions = false } = {}) {
    const overlay = document.createElement('div');
    overlay.className = 'add-project-overlay np-overlay';

    const dialog = document.createElement('div');
    dialog.className = 'add-project-dialog np-dialog';
    dialog.innerHTML = `
      <div class="np-form">
        <h3>New project</h3>
        <div class="np-row-head">
          <label class="new-project-label">Working directory</label>
          <button type="button" class="np-link" id="np-pick-workdir"></button>
        </div>
        <div class="np-folders" id="np-workdir"></div>
        <div class="np-attach" id="np-attach"></div>
        <label class="new-project-label" for="np-name">Name</label>
        <div class="folder-input-row">
          <input type="text" id="np-name" placeholder="Website redesign" autocomplete="off" spellcheck="false">
        </div>
        <div class="np-row-head">
          <label class="new-project-label">Additional folders</label>
          <button type="button" class="np-link" id="np-add-folder">${PICONS.plus(11)}<span>Add folder</span></button>
        </div>
        <div class="np-folders" id="np-folders"></div>
        <div class="np-branch-line" id="np-branch-line" style="display:none;"></div>
        <div class="np-branch" id="np-branch" style="display:none;">
          <label class="new-project-label" for="np-branch-name">Worktree branch</label>
          <div class="np-inline">
            <input type="text" id="np-branch-name" class="np-input mono" spellcheck="false" title="One branch name for every worktree">
            <label class="ws-check"><input type="checkbox" id="np-shared-branch" checked> Same branch in every repo</label>
          </div>
          <div class="np-help" id="np-branch-help"></div>
        </div>
        <label class="new-project-label" for="np-notes">Plan and todos</label>
        <select class="ws-select" id="np-notes"></select>
        <div class="np-help" id="np-notes-help"></div>
        <div class="notes-preview" id="np-notes-preview"></div>
        <div class="notes-reference" id="np-notes-ref"></div>
        <div class="add-project-error" id="np-error"></div>
        <div class="add-project-actions">
          <button class="add-project-cancel-btn" type="button">Cancel</button>
          <button class="add-project-add-btn" type="button">Create project</button>
        </div>
      </div>
      <div class="np-preview" id="np-preview"></div>
    `;
    overlay.appendChild(dialog);
    document.body.appendChild(overlay);

    const q = (sel) => dialog.querySelector(sel);
    const nameInput = q('#np-name');
    const workdirEl = q('#np-workdir');
    const pickWorkdirBtn = q('#np-pick-workdir');
    const foldersEl = q('#np-folders');
    const branchSection = q('#np-branch');
    const branchLine = q('#np-branch-line');
    const branchInput = q('#np-branch-name');
    const sharedBox = q('#np-shared-branch');
    const branchHelp = q('#np-branch-help');
    const errorEl = q('#np-error');
    const previewEl = q('#np-preview');
    const createBtn = q('.add-project-add-btn');
    const notesSelect = q('#np-notes');
    const notesHelp = q('#np-notes-help');
    const notesPreviewEl = q('#np-notes-preview');
    const notesRefEl = q('#np-notes-ref');
    const attachEl = q('#np-attach');
    // The working directory's existing sessions: { sessionIds, assignedElsewhere }.
    let candidates = null;
    let searchingSessions = false;
    let searchNumber = 0; // only the latest search may answer
    let attachChoice = null; // the user's own tick; null follows the default
    let notesFolder = ''; // '' keeps the plan and todos in the project folder
    let chosenNotes = null; // what the user picked in the list; null follows the default
    let addReference = false;
    let creating = false;
    let closed = false;
    let nameTyped = !!initialName.trim();
    const notes = createNotesPreview({ onChange: renderNotes });

    // mode is null until the folder is known: a plain folder becomes in-place on
    // its own, a repository asks. A caller may decide up front with f.mode.
    const newFolder = (folderPath, mode = null) => ({ path: folderPath, mode, branch: '', git: null, envFiles: [], copyEnv: new Set() });
    const extras = [];
    for (const f of initialFolders) {
      if (!extras.some(e => samePlace(e.path, f.path))) extras.push(newFolder(f.path, f.mode || null));
    }
    let working = null;
    if (initialWorkdir) working = takeExtra(initialWorkdir) || newFolder(initialWorkdir);
    const folders = () => (working ? [working, ...extras] : [...extras]);

    nameInput.value = proposedName({ name: initialName, typed: nameTyped, workingDirectory: working?.path });

    let projectsRoot = '~/Switchboard';
    try { projectsRoot = (await window.api.getProjectsRoot()) || projectsRoot; } catch {}
    const shortPath = (p) => (typeof shortProjectPath === 'function' ? shortProjectPath(p) : p);
    const slug = () => slugifyClient(nameInput.value);
    const branchName = () => (sharedBox.checked && branchInput.value.trim()) || slug();
    // With one shared name every worktree uses it; otherwise each repo names its own, defaulting to the slug.
    const branchFor = (folder) => (sharedBox.checked ? branchName() : (folder.branch.trim() || slug()));
    const hasWorktree = () => folders().some(f => f.mode === 'worktree');

    /** Removes the additional folder naming this path and returns it, or null. */
    function takeExtra(folderPath) {
      const i = extras.findIndex(f => samePlace(f.path, folderPath));
      return i === -1 ? null : extras.splice(i, 1)[0];
    }

    function render() {
      renderFolders();
      renderPreview();
    }

    function renderBranchLine() {
      const any = hasWorktree();
      branchLine.style.display = any ? '' : 'none';
      if (!any) branchSection.style.display = 'none';
      branchLine.innerHTML = sharedBox.checked
        ? `Worktrees use branch <span class="np-branch-name mono">${escapeHtml(branchName())}</span> · <button type="button" class="np-link" id="np-branch-change">Change</button>`
        : `Each worktree names its own branch · <button type="button" class="np-link" id="np-branch-change">Change</button>`;
      branchLine.querySelector('#np-branch-change').onclick = () => {
        const open = branchSection.style.display === 'none';
        branchSection.style.display = open ? '' : 'none';
        if (open && sharedBox.checked) branchInput.focus();
      };
      branchInput.placeholder = slug();
      branchInput.style.display = sharedBox.checked ? '' : 'none';
      branchHelp.textContent = sharedBox.checked
        ? 'One branch name, checked out in every worktree.'
        : 'Each worktree gets its own branch. Name them on the rows above; empty means the project name.';
    }

    function emptyRow(text) {
      const none = document.createElement('div');
      none.className = 'np-folder-none';
      none.textContent = text;
      return none;
    }

    const attaching = () => !!candidates?.sessionIds.length && attachChecked({
      choice: attachChoice,
      attachSessions,
      atOrigin: !!working && samePlace(working.path, initialWorkdir),
    });

    /** Forgets what was found and ticked for the previous working directory. */
    async function searchSessions() {
      const number = ++searchNumber;
      candidates = null;
      attachChoice = null;
      searchingSessions = !!working;
      renderAttach();
      if (!working) return;
      let found = null;
      try { found = await window.api.getSessionCandidates(working.path); } catch {}
      // Another directory, or no dialog any more.
      if (closed || number !== searchNumber) return;
      searchingSessions = false;
      // Without an answer there is nothing to offer; creating still works.
      candidates = found?.ok ? found : null;
      renderAttach();
      renderPreview();
      updateCreateButton();
    }

    function renderAttach() {
      const parts = [];
      const count = candidates?.sessionIds.length || 0;
      if (count) {
        const label = document.createElement('label');
        label.className = 'ws-check';
        const box = document.createElement('input');
        box.type = 'checkbox';
        box.checked = attaching();
        box.onchange = () => { attachChoice = box.checked; renderPreview(); };
        label.append(box, Object.assign(document.createElement('span'), { textContent: attachLabel(count) }));
        parts.push(label);
      }
      const note = elsewhereNote(candidates?.assignedElsewhere);
      if (note) parts.push(Object.assign(document.createElement('div'), { className: 'np-help', textContent: note }));
      attachEl.replaceChildren(...parts);
    }

    function removeFolder(folder) {
      if (folder === working) {
        working = null;
        searchSessions();
        nameInput.value = proposedName({ name: nameInput.value, typed: nameTyped, workingDirectory: '' });
      } else {
        extras.splice(extras.indexOf(folder), 1);
      }
      render();
    }

    function folderRow(folder) {
      const isRepo = folder.git?.git === true;
      const asking = folder.mode === null && isRepo;
      const row = document.createElement('div');
      row.className = 'np-folder' + (asking ? ' np-folder--ask' : '');
      row.dataset.path = folder.path;
      let detail;
      if (folder.git === null) detail = shortPath(folder.path) + ' · checking…';
      else if (folder.mode === 'worktree') detail = `worktree · repos/${pathBasename(folder.path)} · ${branchFor(folder)}`;
      else if (isRepo) detail = `${asking ? '' : 'in place · '}on ${folder.git.branch} · ${shortPath(folder.path)}`;
      else detail = `in place · ${shortPath(folder.path)}`;
      row.innerHTML = `<span class="np-folder-icon${folder.mode === 'worktree' ? ' is-worktree' : ''}">${folder.mode === 'worktree' ? PICONS.branch(13) : PICONS.folder(13)}</span>` +
        `<span class="np-folder-name">${escapeHtml(pathBasename(folder.path))}</span>` +
        `<span class="np-folder-path mono" title="${escapeHtml(folder.path)}">${escapeHtml(detail)}</span>`;
      const remove = document.createElement('button');
      remove.type = 'button';
      remove.className = 'np-x';
      remove.title = 'Remove';
      remove.innerHTML = '&times;';
      remove.onclick = () => removeFolder(folder);
      row.appendChild(remove);
      if (asking) {
        // The one decision a repository needs, asked once, where it matters.
        const ask = document.createElement('div');
        ask.className = 'np-ask';
        ask.innerHTML = `<div class="np-ask-q">This is a git repository. How should the project work in it?</div>
          <div class="np-ask-opts">
            <div class="np-ask-opt"><button type="button" class="ws-btn np-ask-btn" data-mode="in-place">As it is</button><div class="np-help">Sessions work in the folder, on whatever is checked out.</div></div>
            <div class="np-ask-opt"><button type="button" class="ws-btn np-ask-btn np-ask-btn--wt" data-mode="worktree">New worktree</button><div class="np-help">A worktree under the project on its branch. Your checkout is untouched.</div></div>
          </div>`;
        ask.querySelectorAll('.np-ask-btn').forEach(btn => { btn.onclick = () => { folder.mode = btn.dataset.mode; render(); }; });
        row.appendChild(ask);
      }
      // git worktree add checks out tracked files only, so the repository's
      // .env stays behind. Offer the ones it has; an in-place folder keeps its
      // own and needs nothing.
      if (folder.mode === 'worktree' && folder.envFiles.length) row.appendChild(envFilesBlock(folder));
      if (folder.mode === 'worktree' && !sharedBox.checked) {
        const line = document.createElement('div');
        line.className = 'np-folder-branch';
        line.innerHTML = `${PICONS.branch(11)}<span>branch</span>`;
        const input = document.createElement('input');
        input.type = 'text';
        input.className = 'np-input mono';
        input.spellcheck = false;
        input.placeholder = slug();
        input.value = folder.branch;
        input.oninput = () => { folder.branch = input.value; renderPreview(); };
        line.appendChild(input);
        row.appendChild(line);
      }
      return row;
    }

    function envFilesBlock(folder) {
      const env = document.createElement('div');
      env.className = 'np-folder-env';
      const toolbar = document.createElement('div');
      toolbar.className = 'np-env-toolbar';
      const title = document.createElement('span');
      title.className = 'np-env-title';
      title.textContent = 'Environment files';
      const count = document.createElement('span');
      count.className = 'np-env-count';
      count.setAttribute('aria-live', 'polite');
      const actions = document.createElement('div');
      actions.className = 'np-env-actions';
      const all = document.createElement('button');
      all.type = 'button';
      all.className = 'np-link';
      all.textContent = 'Select all';
      const none = document.createElement('button');
      none.type = 'button';
      none.className = 'np-link';
      none.textContent = 'Select none';
      actions.append(all, none);
      toolbar.append(title, count, actions);
      const help = document.createElement('div');
      help.className = 'np-env-help';
      help.textContent = 'Copy selected files into the new worktree. Existing files are kept.';
      const boxes = document.createElement('div');
      boxes.className = 'np-env-files';
      boxes.setAttribute('role', 'group');
      boxes.setAttribute('aria-label', `Environment files for ${pathBasename(folder.path)}`);
      const inputs = [];
      const updateSelection = () => {
        const selected = folder.envFiles.filter(name => folder.copyEnv.has(name)).length;
        count.textContent = `${selected} of ${folder.envFiles.length} selected`;
        all.disabled = selected === folder.envFiles.length;
        none.disabled = selected === 0;
      };
      const selectFiles = selected => {
        folder.copyEnv = new Set(selected ? folder.envFiles : []);
        for (const input of inputs) input.checked = selected;
        updateSelection();
        renderPreview();
      };
      all.onclick = () => selectFiles(true);
      none.onclick = () => selectFiles(false);
      for (const name of folder.envFiles) {
        const label = document.createElement('label');
        label.className = 'ws-check np-env-file';
        const box = document.createElement('input');
        box.type = 'checkbox';
        box.checked = folder.copyEnv.has(name);
        box.onchange = () => {
          if (box.checked) folder.copyEnv.add(name); else folder.copyEnv.delete(name);
          updateSelection();
          renderPreview();
        };
        inputs.push(box);
        label.appendChild(box);
        label.appendChild(Object.assign(document.createElement('span'), { className: 'mono', textContent: name }));
        boxes.appendChild(label);
      }
      updateSelection();
      env.append(toolbar, help, boxes);
      return env;
    }

    function renderFolders() {
      pickWorkdirBtn.textContent = working ? 'Change' : 'Choose folder';
      workdirEl.replaceChildren(working
        ? folderRow(working)
        : emptyRow('None. Sessions start in the project folder.'));
      foldersEl.replaceChildren(...(extras.length
        ? extras.map(folderRow)
        : [emptyRow('None. Add any other folder the sessions need.')]));
      renderAttach();
      renderBranchLine();
      syncNotes();
      updateCreateButton();
    }

    function updateCreateButton() {
      const undecided = folders().some(f => f.mode === null && f.git?.git === true);
      // Not known yet whether it is a repository, so where the notes go either.
      const checking = !!working && working.git === null;
      // Creating before the sessions are offered would leave them behind unasked.
      createBtn.disabled = creating || checking || undecided || notes.state.loading || searchingSessions;
      createBtn.title = undecided ? 'Choose how to work in each repository first.'
        : checking ? 'Checking the working directory…'
          : notes.state.loading ? 'Checking the plan and todos folder…'
            : searchingSessions ? 'Looking for existing sessions…' : '';
    }

    /** Applies the user's choice, or the default, and draws the list. */
    function syncNotes() {
      const options = notesFolderOptions(folders());
      // The chosen folder was removed, or is no longer used in place.
      if (chosenNotes !== null && !options.some(o => o.value === chosenNotes)) chosenNotes = null;
      const target = chosenNotes ?? defaultNotesFolder(working);
      notesSelect.replaceChildren(...options.map(o => Object.assign(document.createElement('option'), { value: o.value, textContent: o.label })));
      notesSelect.value = target;
      notesHelp.textContent = target
        ? 'Kept in docs/switchboard of the repository, to be versioned with it.'
        : options.length > 1
          ? 'Kept in the project folder, on this machine only.'
          : 'Kept in the project folder. Add a git repository, used as it is, to keep them there.';
      if (target === notesFolder) {
        // What was said about a refused default may be about a folder now gone.
        if (!target) renderNotes(notes.state);
        return;
      }
      notesFolder = target;
      // The box was ticked for the files of another folder.
      addReference = false;
      if (target) notes.load({ folder: target });
      else notes.clear();
    }

    function chooseNotes(folderPath) {
      chosenNotes = folderPath;
      syncNotes();
      // Also when nothing changed: it drops what was said about a refused default.
      renderNotes(notes.state);
      renderPreview();
    }

    function renderNotes(state) {
      const refusedDefault = state.result && !state.result.ok && chosenNotes === null
        && working && notesFolder === working.path;
      if (refusedDefault) {
        // Remembered on the folder, so it is not asked again at the next render.
        working.notesRefused = state.result.error;
        syncNotes();
        renderPreview();
        return;
      }
      renderNotesPreview(notesPreviewEl, state, { onKeepInProjectFolder: () => chooseNotes('') });
      if (!notesFolder && chosenNotes === null && working?.notesRefused) {
        const refusal = document.createElement('div');
        refusal.className = 'notes-preview-error';
        refusal.textContent = `Not kept in the repository: ${working.notesRefused}`;
        notesPreviewEl.replaceChildren(refusal);
      }
      renderReferenceOption(notesRefEl, state.result?.reference, addReference, (checked) => { addReference = checked; });
      updateCreateButton();
    }

    function startsIn() {
      if (!working) return 'the project folder';
      if (working.mode === 'worktree') return `repos/${pathBasename(working.path)}`;
      if (working.mode === 'in-place') return shortPath(working.path);
      return 'the working directory';
    }

    function renderPreview() {
      const s = slug();
      const worktrees = folders().filter(f => f.mode === 'worktree');
      // A repository still being asked about is left out until it is decided.
      const isInPlace = (f) => f.mode === 'in-place' || (f.mode === null && f.git?.git !== true);
      const inPlace = extras.filter(isInPlace);
      const tree = [
        `<span class="np-tree-root">${escapeHtml(shortPath(projectsRoot))}/${escapeHtml(s)}/</span>`,
        `<span class="np-tree-item">CLAUDE.md <em>· the brief, read by every session</em></span>`,
        `<span class="np-tree-item">AGENTS.md <em>· the same brief, for Codex</em></span>`,
        notesFolder
          ? `<span class="np-tree-item">memory.md <em>· when a session needs it</em></span>`
          : `<span class="np-tree-item">plan.md <em>· todos.md · when a session needs them</em></span>`,
      ];
      if (worktrees.length) {
        tree.push(`<span class="np-tree-item np-tree-dir">repos/</span>`);
        for (const f of worktrees) {
          const role = f === working ? ' · working directory' : '';
          tree.push(`<span class="np-tree-sub">${PICONS.branch(11)}${escapeHtml(pathBasename(f.path))} <em>· branch ${escapeHtml(branchFor(f))}${role}</em></span>`);
          const env = f.envFiles.filter(name => f.copyEnv.has(name));
          if (env.length) tree.push(`<span class="np-tree-sub np-tree-env"><em>copied in: ${escapeHtml(env.join(', '))}</em></span>`);
        }
      }
      const section = (label, list) => (list.length
        ? `<div class="np-preview-sec"><span class="np-preview-label">${label}</span>${list.map(f => `<span class="np-preview-row mono" title="${escapeHtml(f.path)}">${PICONS.folder(11)}<span>${escapeHtml(shortPath(f.path))}</span></span>`).join('')}</div>`
        : '');
      previewEl.innerHTML = `
        <div class="np-preview-title">What you get</div>
        <div class="np-tree mono">${tree.join('')}</div>
        ${section('Working directory', working && isInPlace(working) ? [working] : [])}
        ${section('Also works in place', inPlace)}
        <div class="np-preview-foot">Sessions start in ${escapeHtml(startsIn())} and can read ${working ? 'the project folder and ' : ''}every folder listed here.${attaching() ? ` ${candidates.sessionIds.length === 1 ? 'The existing session is' : `The ${candidates.sessionIds.length} existing sessions are`} attached to it.` : ''}</div>`;
    }

    function showError(text) {
      errorEl.textContent = text;
      errorEl.style.display = text ? 'block' : 'none';
    }

    function close() {
      closed = true;
      overlay.remove();
      document.removeEventListener('keydown', onKey);
    }

    async function loadFolder(folder) {
      // A worktree only gets the repository's tracked files, so ask the folder
      // what .env files it has at the same time as its git state.
      const [git, env] = await Promise.all([
        window.api.getFolderGitStatus(folder.path).catch(() => ({ git: false })),
        window.api.listEnvFiles(folder.path).catch(() => null),
      ]);
      // Removed or replaced while we were asking.
      if (closed || !folders().includes(folder)) return;
      folder.git = git || { git: false };
      folder.envFiles = env?.files || [];
      folder.copyEnv = new Set(env?.defaults || []);
      if (!folder.git.git && folder.mode === null) folder.mode = 'in-place';
      render();
    }

    async function addFolder(folderPath) {
      if (!folderPath || folders().some(f => samePlace(f.path, folderPath))) return;
      const folder = newFolder(folderPath);
      extras.push(folder);
      render();
      await loadFolder(folder);
    }

    async function setWorkingDirectory(folderPath) {
      if (!folderPath || (working && samePlace(working.path, folderPath))) return;
      // An additional folder moves up, with what is already known and decided.
      const moved = takeExtra(folderPath);
      working = moved || newFolder(folderPath);
      nameInput.value = proposedName({ name: nameInput.value, typed: nameTyped, workingDirectory: working.path });
      searchSessions();
      render();
      if (!moved) await loadFolder(working);
    }

    async function create() {
      // Enter reaches here too: it must neither start a second creation nor get
      // past a disabled button.
      if (creating || createBtn.disabled) return;
      const name = nameInput.value.trim();
      if (!name) { showError('Give the project a name.'); nameInput.focus(); return; }
      showError('');
      // What the user agreed to is what is on screen now.
      const reference = addReference && notesFolder ? referenceOfferModel(notes.state.result?.reference).files : null;
      const attachIds = attaching() ? [...candidates.sessionIds] : null;
      creating = true;
      updateCreateButton();
      createBtn.textContent = hasWorktree() ? 'Creating worktrees…' : 'Creating…';
      let result;
      try {
        result = await window.api.createProject({
          name,
          folders: folders().map(f => ({
            path: f.path,
            mode: f.mode || 'in-place',
            branch: f.mode === 'worktree' && !sharedBox.checked ? f.branch.trim() : '',
            copyEnv: f.mode === 'worktree' ? f.envFiles.filter(name => f.copyEnv.has(name)) : [],
          })),
          ...(working ? { workingDirectory: working.path } : {}),
          sharedBranch: sharedBox.checked,
          branchName: branchInput.value.trim(),
          ...(notesFolder ? { notesFolder } : {}),
        });
      } catch (err) {
        result = { error: err.message };
      }
      if (!result?.ok) {
        creating = false;
        createBtn.textContent = 'Create project';
        updateCreateButton();
        showError(result?.error || 'Could not create the project.');
        return;
      }
      const referenceProblem = reference ? await addReferenceAfterCreate(result.project.id, reference) : null;
      const attachProblem = attachIds ? await attachAfterCreate(result.project.id, attachIds) : null;
      close();
      projectsUi.selectedProjectId = result.project?.id || null;
      setProjectTab(projectsUi.selectedProjectId, 'overview');
      saveProjectsUi();
      await loadProjects();
      const tab = document.querySelector('.sidebar-tab[data-tab="projects"]');
      if (tab && activeTab !== 'projects') tab.click();
      else showProjectOverview();
      const problems = [];
      if (result.errors?.length) {
        problems.push(`Some worktrees could not be made:\n\n${result.errors.join('\n')}\n\nAttach them again from the project settings.`);
      }
      if (result.notesErrors?.length) {
        problems.push(`The plan and todos folder is not fully set up:\n\n${result.notesErrors.join('\n')}`);
      }
      if (referenceProblem) problems.push(referenceProblem);
      if (attachProblem) problems.push(attachProblem);
      if (problems.length) alert(`Project created.\n\n${problems.join('\n\n')}`);
    }

    /** What went wrong, or null. The project is made either way. */
    async function attachAfterCreate(projectId, sessionIds) {
      let outcome;
      try {
        outcome = await window.api.assignSessions(projectId, sessionIds);
      } catch (err) {
        outcome = { error: err.message };
      }
      if (outcome?.ok) {
        // Filed elsewhere, or gone, since they were counted on screen.
        return outcome.ignored > 0
          ? `${outcome.assigned} of ${sessionIds.length} existing sessions were attached. The others now belong to another project or no longer exist.`
          : null;
      }
      return `The existing sessions were not attached: ${outcome?.error || 'unknown error'}\n\nUse "Move to project…" on them in the Sessions tab.`;
    }

    pickWorkdirBtn.onclick = async () => {
      const picked = await window.api.browseFolder();
      if (!closed) await setWorkingDirectory(picked);
    };
    q('#np-add-folder').onclick = async () => {
      const picked = await window.api.browseFolder();
      if (!closed) await addFolder(picked);
    };
    q('.add-project-cancel-btn').onclick = close;
    createBtn.onclick = create;
    notesSelect.onchange = () => chooseNotes(notesSelect.value);
    nameInput.addEventListener('input', () => {
      nameTyped = nameInput.value.trim() !== '';
      renderBranchLine();
      renderPreview();
    });
    branchInput.addEventListener('input', () => { renderBranchLine(); renderPreview(); });
    sharedBox.addEventListener('change', render);

    function onKey(e) {
      if (e.key === 'Escape') close();
      if (e.key === 'Enter' && (document.activeElement === nameInput || document.activeElement === branchInput)) create();
    }
    document.addEventListener('keydown', onKey);

    searchSessions();
    render();
    for (const folder of folders()) loadFolder(folder).catch(() => {});
    (working ? nameInput : pickWorkdirBtn).focus();
  }

  const api = { showNewProjectDialog, slugifyClient, proposedName, defaultNotesFolder, attachChecked, attachLabel, elsewhereNote };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else Object.assign(root, api);
})(typeof window !== 'undefined' ? window : globalThis);
