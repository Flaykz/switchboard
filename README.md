# Switchboard

Your command center for CLI coding sessions.

Switchboard is a desktop app that puts every Claude Code and Codex session, across every project, in one window. Launch, resume, fork, and monitor sessions without juggling terminal tabs or digging through `~/.claude/projects` and `~/.codex/sessions` for that one conversation from last week.

> This repository is [Flaykz/switchboard](https://github.com/Flaykz/switchboard), an unofficial fork of [doctly/switchboard](https://github.com/doctly/switchboard). Its main addition: a project can [keep its plan and todos in an attached repository](#keeping-the-plan-and-todos-in-a-repository), versioned with the code. It also quotes session prompts more safely, sanitizes rendered Markdown, and fixes tests and quoted hook commands on Windows. Until the fork publishes its first packaged release (1.1.0), [run it from source](#running-from-source).

![Switchboard](build/screenshot.png)

**[Fork releases](https://github.com/Flaykz/switchboard/releases)** · **[Join the Slack community](https://join.slack.com/t/doctly-ai/shared_invite/zt-4948uf70i-_WeI229ehttWfvjWvGxl3Q)**

## Contents

- [Install](#install)
- [Supported CLIs](#supported-clis)
- [Features at a glance](#features-at-a-glance)
- [Sessions](#sessions)
- [Projects](#projects)
- [Project Tasks and Server Logs](#project-tasks-and-server-logs)
- [Keyboard shortcuts](#keyboard-shortcuts)
- [Development](#development)
- [Further reading](#further-reading)

## Install

Grab the release for your platform from the [fork's releases page](https://github.com/Flaykz/switchboard/releases). Releases before 1.1.0 have no packages.

| Platform | Package |
|---|---|
| Windows | `.exe` installer |
| Linux | `.AppImage`, `.deb`, or `.pacman` (Arch/Manjaro) |

On Arch the package is named **`switchboard-doctly`**. The app is still called Switchboard everywhere you see it. Uninstall with `sudo pacman -R switchboard-doctly`.

Packaged builds check GitHub Releases for updates on launch and every 4 hours, download in the background, and show a toast when an update is ready. Restart to install immediately, or dismiss and it installs on next quit. To build from source instead, see [Development](#development).

Packages built from this fork follow the fork's releases, not doctly's. A Switchboard installed from doctly keeps following doctly: install a fork package once to switch. The fork has no Apple signing certificate, so its releases come without a macOS package: [run it from source](#running-from-source) there.

## Supported CLIs

| | Claude Code (`claude`) | Codex (`codex`) |
|---|---|---|
| Browse and search history | ✅ | ✅ |
| Resume a session | ✅ | ✅ |
| Start a new session | ✅ | ✅ |
| Fork a session | ✅ | ✅ |
| Read in the message viewer | ✅ | ✅ |
| Status and activity indicators | ✅ | ✅ |
| Session names from `/rename` | ✅ | — |
| IDE emulation (diff review) | ✅ | — |
| Plans and memory files | ✅ | — |

Sessions from both CLIs share one sidebar, each row marked with its CLI's logo. A fork runs on the CLI that wrote the session being forked.

Turn either CLI off under **CLI Agents** in Settings. A switched-off CLI is not scanned, not watched, and not offered when you start a session, and its sessions are hidden. Its history is kept, so switching it back on restores everything immediately. At least one CLI always stays on.

## Features at a glance

- **Session browser** — Every session from every supported CLI, organized by folder, searchable by content.
- **Fork and resume** — Branch off from any point in a session's history.
- **Built-in terminal** — Connect to running sessions or launch new ones without leaving the app.
- **Status notifications** — In-app alerts when a session is waiting for permission approval or user input.
- **Session grid** — Live terminals for all open sessions on one screen.
- **Per-CLI launch options** — Permission mode, worktree, sandbox, approval policy, model, and effort, set per session, per project, or globally.
- **IDE emulation** (Claude only) — Review and edit Claude's proposed diffs in a side panel before they land.
- **Projects** — Group work by what it is, not where it lives: a folder on disk, a brief the agent reads, a plan, a todo list, and the sessions filed under it.
- **Git → Worktrees** — Every git worktree of a project's repositories in one list: create, open, lock, move, prune, and remove them, and start a session in any of them.
- **Project tasks and server logs** — Run `.vscode/tasks.json` commands and keep their logs beside your sessions.
- **Scheduled tasks** — Start a session with a prompt on a timer, in a project, a track, or any folder.
- **Plans and memory** (Claude only) — Browse and edit plan files and `CLAUDE.md` in one place.
- **Activity stats** — Heatmap of your coding activity across all projects.

## Sessions

The **Sessions** tab lists every session grouped by the folder it runs in. Full-text search finds a session by what was discussed, not just when it happened. Any session can be resumed, forked from any point in its history, or read in the message viewer.

### Launch options

Each CLI exposes its own options when you start or resume a session:

| CLI | Options |
|---|---|
| Claude Code | Permission mode, worktree, Chrome, model, effort |
| Codex | Sandbox policy, approval policy, model, reasoning effort |

Set them per session, per project, or globally in Settings. Model and effort are chosen per session or per schedule (Codex's model can also be set in Settings); left blank, each CLI uses its own default.

The optional settings (model, effort, allowed tools, additional system prompt, pre-launch command, and additional directories) sit under **More options**, and show on their own once they have a value. Codex's reasoning effort is limited to what the chosen model supports, read from Codex's own model list: choosing a model that does not support the current effort sets it back to Default.

### Scheduled tasks

A scheduled task starts a session with a prompt on a timer: every 15 or 30 minutes, every hour, every day, on weekdays, or every week. Create one with **New scheduled task…** from a project's right-click menu, the **Schedules** button on a project's page, or the clock on a folder in the Sessions tab. Each task's menu shows when it runs next and can edit it, run it now, turn it off, or delete it. Sessions a schedule started are marked with a clock.

Schedules use the same CLI-specific configuration form as **New Session → Configure**. Choose **Use folder defaults** to follow the current settings at each run, or **Customize** to save individual overrides. Each customized field can be reset to its folder default, and Claude and Codex choices are kept separately when switching CLIs.

Legacy schedule imports keep permission mode, allowed tools, additional directories, appended system instructions, and the model, with the old runner's defaults saved explicitly. Budget is intentionally omitted, and effort is left unset. Successfully imported schedules are left alone on later scans.

For Project View schedules, defaults come from the track's starting folder, then the project's default starting folder, then the Switchboard project folder. The schedule dialog shows the resolved folder. Attached project folders are supplied automatically; additional directories in the form are optional extras.

### Status notifications

Switchboard watches every session in the background, Claude and Codex alike, and shows status in the sidebar so you can tell at a glance which sessions need attention while you work in a different one.

![Status Notifications](build/screenshot-notifications.png)

- **Waiting for input** — A session that needs your response is highlighted.
- **Permission approval** — A session blocked on a permission grant or approval gets a badge immediately. Switchboard reads each CLI's own wording, so Claude's permission prompts and Codex's approval requests both register.
- **Activity indicators** — See which sessions are running, idle, or finished.

### Session grid

Toggle the grid from the sidebar for a bird's-eye view of all open sessions, grouped by project.

![Session Grid Overview](build/screenshot-grid.png)

- **Live terminals** — Every open session renders its full terminal in a card, whichever CLI it runs.
- **Status at a glance** — Each card shows a running/stopped/busy dot and last-activity time.
- **Click to focus, double-click to expand** — Click a card header to focus it. Double-click to return to the single-terminal view for that session.
- **Persistent** — The grid preference survives restarts.

### IDE emulation and file preview (Claude only)

Switchboard can act as an IDE for Claude Code. It speaks Claude CLI's own IDE protocol, so Codex sessions launch without it. When enabled, Claude's file opens and proposed edits appear in a side panel next to the terminal instead of going to an external editor.

![IDE Emulation](build/screenshot-ide.png)

- **Diff review** — A proposed change shows up as a diff. Accept or reject it in place.
- **Inline and side-by-side** — Toggle between unified and side-by-side views. The choice is remembered.
- **Partial acceptance** — In inline mode, accept or reject individual chunks, then submit the result.
- **File viewer** — Clickable file links in terminal output (OSC 8 hyperlinks) open in the side panel. Code gets syntax highlighting; images, PDFs, and PowerPoint decks open as previews; HTML opens in a sandboxed preview; and JSON and JSONC files open as a collapsible tree that keeps key order, exact numbers, and duplicate keys, with a jump to the line where a broken file goes wrong.

To let Claude use VS Code, Cursor, or another editor instead, uncheck **IDE Emulation** in **Global Settings**. Switchboard then stops registering as an IDE and Claude CLI discovers your real editor. The change applies to new sessions only.

## Projects

The Sessions tab groups sessions by the folder they run in. The **Projects** tab groups them by the work they belong to.

| | What it is |
|---|---|
| **Project** | A piece of work with a folder on disk. Everything else about it is optional. |
| **Track** | A line of effort inside a project, with its own sessions. Optional. |
| **Session** | A session as it is today, plus the project it belongs to. |
| **Folder** | What the Sessions tab shows: a path on disk. A project can attach any number. |

![Project View overview](build/project-view-overview.png)

### The project folder and brief

Every project gets a real folder of its own, the **project folder**, under `~/Switchboard/<name>` (change the parent under **Projects Folder** in Global Settings). It is where Switchboard keeps the project's instructions and memory, apart from the code. Switchboard writes a starter brief into `CLAUDE.md` and `AGENTS.md` there. The brief tells the agent where the project's files go, and the agent creates them when it first needs them:

| File | Purpose |
|---|---|
| `plan.md` | The plan, in whatever form fits the work |
| `plan-tracker.md` | Phases with checkboxes, so Switchboard can show progress |
| `todos.md` | Follow-ups and ideas |
| `memory.md` | Anything worth remembering across sessions |

The plan, its tracker and the todos can live [in an attached repository](#keeping-the-plan-and-todos-in-a-repository) instead, and do by default when the [working directory](#where-sessions-start) is a repository used as it is.

None of these is read at the start of a session, only when the plan or the todos come up. The brief also lists the attached folders and tells the agent to read each folder's own instructions before changing files there. Attaching or detaching a folder updates that list. The rest of the brief is yours to edit.

### Keeping the plan and todos in a repository

A new project keeps them in `docs/switchboard/` of its working directory when that is a git repository used **As it is**, and otherwise in its project folder, on your machine only. Under **Plan and todos**, you can pick either the project folder or any git repository attached to the project **As it is** (not on a worktree):

| Where | Files |
|---|---|
| The repository, in `docs/switchboard/` | `plan.md`, `plan-tracker.md`, `todos.md`, and `instructions.md`, the rules an agent follows to maintain them |
| The project folder, as before | `CLAUDE.md`, `AGENTS.md`, `memory.md` |

Choose in the **New project** dialog, or later with **Change…** in the project's Settings. Notes already in `docs/switchboard/` are reused, not overwritten, and you are warned when another project already keeps its plan and todos there: they would share them. Changing the folder copies and moves nothing: the project only points elsewhere, and asks you to confirm **Start empty** if there is no plan or todos there. An existing `instructions.md` is only replaced when you ask, from **Agent instructions** in Settings.

Sessions started by Switchboard use the attached repository's notes by absolute path, even from a worktree. An agent started outside Switchboard from a clone does not find `instructions.md` by itself, so you can tick **Add a reference for agents** at creation, or use **Add reference…** in Settings. After a preview, this appends one line (in French) to the repository's `CLAUDE.md` or `AGENTS.md`, or both, creating them if neither exists:

```
Plan et todos du projet : lire et suivre @docs/switchboard/instructions.md
```

If the repository is moved, unmounted or no longer attached, the project shows **Notes not found** and **Locate notes…** rather than starting an empty plan. If `docs/switchboard/` is simply absent, for instance on another branch, Switchboard says so and asks before adding anything.

Switchboard never commits or pushes these files: review and commit them yourself. Once pushed, they are visible to everyone with access to the repository, so keep secrets and paths from your own machine out of them.

### Where sessions start

A project's **working directory** is where its work happens: one of its attached folders, typically the repository. New sessions start there. A track can choose its own folder instead (**Start in**). The working directory is optional: without one, sessions start in the project folder.

Change it under **Working directory** in the project's Settings. The change applies to new sessions only: earlier ones resume where they were launched. The folder holding it cannot be detached until you choose another working directory, or the project folder.

A session launched outside Switchboard, or from the Sessions tab, joins the project when it runs in the working directory, one of its subfolders, or a linked git worktree of that repository. This is limited on purpose:

- Only sessions created after the working directory was chosen. A project from an earlier version is unchanged until you change its working directory.
- Never when several active projects match the same folder, a project from an earlier version included.
- A project marked as done takes none. Reopening it files the sessions launched in the meantime.
- Filing a session in a project by hand takes precedence, and a session you removed from a project does not come back.

Wherever a project session starts, Switchboard passes the project folder and every attached folder to the CLI as extra directories, so the agent can read and edit all of them. The exception is a session working in a git worktree (including one started with Claude's worktree option): the other checkouts of that repository are left out, so the agent does not edit the wrong one. It still gets the notes folder kept in one of them. Directories you list yourself under Additional Directories are always passed.

The two CLIs handle this differently:

- **Claude** loads the `CLAUDE.md` from each of those directories.
- **Codex** only reads `AGENTS.md` from the folder it starts in, so a Codex session that starts in the working directory or another attached folder does not see the project brief or the other instructions kept in the project folder. Codex also refuses extra directories unless its sandbox is `workspace-write` or `danger-full-access`, so Switchboard's global default for Codex is `workspace-write`. Choose "Default" in Settings to hand the choice back to Codex's own config. Under `read-only` the extra directories are left off, since read-only can read every path anyway. `codex resume` and `codex fork` refuse them too ([openai/codex#69148](https://github.com/openai/codex/issues/69148)), so under `workspace-write` a forked session cannot write to the attached folders and a resumed one keeps those it was created with. On Windows, `workspace-write` also needs a Codex sandbox configured (`sandbox = "elevated"` or `"unelevated"` under `[windows]` in Codex's `config.toml`); without one Codex runs read-only, and Switchboard leaves the extra directories off.
- **Codex commits** need your approval under `workspace-write`, because that sandbox keeps `.git` read-only, even when it is declared as a writable root. So when Approval is left on Default, Switchboard passes `--ask-for-approval on-request` to new, resumed and forked sessions; with `never` in Codex's config, no commit would get through. An Approval you choose wins. Scheduled runs are left to Codex's config, as nobody is there to approve. To hand approvals back to Codex's config, set Sandbox to Default.
- **Codex forks**: with codex-cli 0.179.0, `codex fork` failed under `workspace-write` ("The server did not confirm the requested fork permissions or directories"), even with no project or extra directory. It worked under `read-only`. The cause is not established.

**Claude folder trust.** On launch, resume and fork, Claude asks whether to trust each extra directory it does not know yet, the project folder included, and the answer only lasts for that session. According to Claude's own message, starting `claude` once in a folder and accepting it covers everything inside for good: doing so in `~/Switchboard` covers the project folders. Switchboard does not change these trust settings.

### Overview and working mode

The Projects tab lists projects only. Selecting one opens its **Overview**: the plan's progress, open todos, the newest files in the project folder, attached folders (the working directory marked), files you've dropped in, and one card per track with its latest sessions. A file opens in the **Files** tab, which browses the whole project folder in the same viewer. Notes kept in a repository are listed above the tree.

Opening a session from there switches to working mode: a slim project strip on top, a session list beside the terminal, and the plan and todo counts at the foot of the list.

![Project View session workspace](build/project-view-session.png)

- **Grouping** — Group the list by **Time** (today, yesterday, this week...), **Track**, or **State** (needs input, running, idle).
- **Rows** — Each row shows the title, the track, the CLI, its age, and message count. Right-click a project, track, or session for its actions.
- **Ordering** — Projects and sessions are ordered by their last event: a new session started, a turn finished, or the CLI asked for something. Opening or resuming a session does not move it, so the list holds still under a click. A session that is still working does not move while its transcript grows, so two working sessions hold their places instead of leapfrogging.
- **Archived** — Archived sessions sit in a closed "Archived" line at the foot of the list and under each track card. One click opens them, dimmed, in place.

The project's **Settings** tab is a list of rows: the name, the project folder, where the plan and todos are kept, the working directory, the additional folders, the worktree branch, and the tracks. Changes save as you make them. The working directory and folder rows show the branch each folder is on, read from git when the page opens, and "modified" when there are uncommitted changes.

### Creating and organizing projects

![Project View new session menu](build/project-view-new-session-menu.png)

- **New project** — Start with the working directory: it proposes the project's name. Add any other folder the sessions need under **Additional folders**. A git repository is used **As it is** or on a **New worktree**; a worktree chosen as the working directory makes that new checkout the working directory. The dialog shows what Create will make: the project folder and its files, and each worktree on its branch. Sessions started from the overview are filed under the project and still show under their folder in the Sessions tab.
- **New project from this folder…** — A button on a folder's header in the Sessions tab opens the same dialog with that folder as the working directory, and its existing sessions ticked to be attached. Untick to leave them.
- **Tracks** — Optional lines of work inside a project, each with its own sessions, **Start in** folder, and CLI. A track card's "Resume latest" reopens its most recent session. "New" starts one there.
- **Move to project** — Any session row has a move action. A session is filed under a project when you launch it from there or move it there, or [from the folder it runs in](#where-sessions-start).
- **Mark as done** — Done projects drop to the bottom, collapsed. Removing a project only forgets it. The folder and the sessions stay on disk.
- **Snooze** — Right-click a project and choose **Snooze**: in 1 hour, in 3 hours, this evening, tomorrow, next week, or a time you pick. It moves to a collapsed **Snoozed** section below Active, and its sessions keep running. It comes back at that time, or sooner if a session needs your input, marked with a violet dot until you open it. **Wake now** brings it back early. A project waiting on your input can't be snoozed.

![Project View snooze](build/project-view-snooze.png)

### Plan tab

![Project View plan and todos](build/project-view-plan.png)

The Plan tab shows the phases in `plan-tracker.md` with their items, the todos, and which sessions started or finished each one. Tick items in place, or start a session on a phase or a todo: it opens with that item as its first prompt, filed under the project. A plan written in Claude Code's plan mode can be adopted into a project from the Plans list.

### Worktrees

Attaching a plain folder uses it where it is. Attaching a git repository asks how the project should work in it:

- **As it is**, on whatever branch is checked out.
- **With its own checkout** under the project folder at `repos/<name>`, on one branch shared by every worktree in the project, or one you name per repository.

A worktree inherits the repository's `.vscode/tasks.json`. Switchboard keeps its generated `CLAUDE.md` and `AGENTS.md` in the project folder; it does not add instruction overrides or ignore rules to attached repositories (the one addition is the [reference line](#keeping-the-plan-and-todos-in-a-repository), if you ask for it). Marking a project done asks whether to keep its worktrees on disk (the default, so the project can be reopened as it was) or delete them. Branches stay.

The project's **Git → Worktrees** view lists every worktree of the project's repositories, wherever it came from: made here, by `claude --worktree` (`.claude/worktrees`), by Codex, or by hand. An attached folder that is not a repository is searched a few levels down for the ones it holds. Each row shows the branch, the folder (the full path is in its tooltip), whether it is locked, missing, or has uncommitted changes, how far it is ahead of or behind its upstream, its last commit, and the sessions running in it. Filter the list or sort it by name or creation time.

- **New worktree** — On a new branch (from HEAD or any branch), an existing branch, a remote branch (a local branch that tracks it), or a detached commit. The folder comes from a template, next to the repository by default (`<repo>.worktrees/<branch>`), and can be changed every time. Optionally attach it to the project, copy the repository's `.env` files, and open a Claude or Codex session or a terminal in it right away.
- **Remove** — Asks before discarding uncommitted changes, unlocks a locked worktree if you say so, and can delete the branch too. A branch that is not merged is only deleted after a second confirmation.
- **Maintenance** — Lock (with a reason) and unlock, move (the project's folder, default folder and track folders follow), repair one worktree or a whole repository, repair a folder moved by hand, prune the records of worktrees whose folder is gone, and remove the worktrees whose branch is already merged.
- **Worktree settings** — The folder template (`$BASE_PATH`, `$BASE_ROOT`, `$BASE_NAME`, `$REF_NAME`, `$INDEX`, `$PROJECT_ROOT`), patterns of files to copy into a new worktree, and commands to run after creating one (such as `npm install`) and before removing one. The commands run in your login shell, in the worktree, and come only from these settings, never from a file in a repository. If the command before removing fails, the worktree stays.

## Project Tasks and Server Logs

Switchboard runs the commands in a project's `.vscode/tasks.json` without needing a debugger. Use it for dev servers, workers, asset watchers, test suites, or any long-running command whose output you want next to your coding sessions.

- **Task launcher** — A play button appears in each project header. In worktree headers it sits between the hide and new-session buttons on hover, and stays visible while a task runs. A project's menu combines the tasks from every attached folder.
- **Live, retained logs** — Running a task keeps the menu open and shows its state on the row. Clicking a task that has run opens its terminal in the main pane, or beside the session list inside a project. Output is kept when you switch away, and the selected task view is restored after a renderer reload.
- **Independent lifecycle** — Tasks run separately from Claude and Codex sessions. Stop or restart them from the terminal header without touching an agent transcript.
- **Project and worktree scope** — Commands run with the selected project or worktree as `${workspaceFolder}`. A worktree inherits its parent project's tasks when it has no `.vscode/tasks.json` of its own. A worktree-local file overrides the inherited one.
- **Compound stacks** — `dependsOn` tasks start several services in parallel, so one click can bring up API + worker + frontend. Stopping the compound stops its children.

Example:

```jsonc
{
  "version": "2.0.0",
  "tasks": [
    {
      "label": "API server",
      "type": "process",
      "command": "${workspaceFolder}/.venv/bin/python",
      "args": ["-m", "uvicorn", "app.main:app", "--reload"],
      "options": { "cwd": "${workspaceFolder}" },
      "isBackground": true
    },
    {
      "label": "Frontend",
      "type": "npm",
      "script": "dev",
      "isBackground": true
    },
    {
      "label": "Full stack",
      "dependsOn": ["API server", "Frontend"],
      "dependsOrder": "parallel"
    }
  ]
}
```

**Supported:** JSON with comments and trailing commas; `shell`, `process`, and `npm` tasks; `dependsOn` and `dependsOrder`; task working directories and environment variables; platform overrides; an optional `options.envFile`; and the common workspace, home, path-separator, and `${env:NAME}` variables.

**Out of scope:** debug adapters, breakpoints, VS Code command and input variables, and problem-matcher diagnostics. The feature is deliberately focused on running commands and seeing their logs.

## Keyboard shortcuts

| Shortcut | Action |
|---|---|
| `Cmd+F` / `Ctrl+F` | Find in file (also works in the terminal) |
| `Cmd+G` / `Ctrl+G` | Go to line |

## Development

### Prerequisites

- **Node.js** 20+
- **npm** 10+
- Build tools for native modules (node-pty, better-sqlite3):
  - **macOS**: Xcode Command Line Tools (`xcode-select --install`)
  - **Linux**: `build-essential` and `python3` (`sudo apt install build-essential python3`)
  - **Windows**: Visual Studio Build Tools or `npm install -g windows-build-tools`

### Running from source

```bash
npm install      # installs dependencies and runs postinstall
npm start        # bundles CodeMirror, then launches Electron
```

After the first run, skip the bundle step for faster iteration:

```bash
npm run electron
```

To keep a development instance's data separate from the installed app, set `SWITCHBOARD_DATA_DIR`:

```bash
npm run electron-dev    # uses ~/.switchboard-dev
```

Run the test suite with:

```bash
npm test
```

### Building

Every build command bundles CodeMirror first, then runs electron-builder. Output goes to `dist/`.

```bash
npm run build           # current platform
npm run build:mac       # DMG + zip (arm64 + x64)
npm run build:win       # NSIS installer (x64 + arm64)
npm run build:linux     # AppImage + deb + pacman (x64 + arm64)
```

**Arch / Manjaro:** the `deb` and `pacman` targets use the `fpm` binary bundled with electron-builder, which links against `libcrypt.so.1`. Arch ships `libxcrypt` without that legacy ABI, so install the compat shim once. `AppImage` builds without it.

```bash
sudo pacman -S libxcrypt-compat
```

### Code signing

Set these environment variables for signed distribution builds:

| Platform | Variables |
|---|---|
| macOS | `CSC_LINK` (p12 certificate) and `CSC_KEY_PASSWORD`, or sign via Keychain |
| Windows | `CSC_LINK` and `CSC_KEY_PASSWORD` for EV/OV code signing |
| Any | `CSC_IDENTITY_AUTO_DISCOVERY=false` to skip signing (CI artifact builds) |

The macOS build uses custom entitlements in `build/entitlements.mac.plist` to allow JIT and unsigned memory execution, which the native modules require.

### Releasing

Every push to `main` goes through [semantic-release](https://semantic-release.gitbook.io/). When the new commits call for a release (`fix:` for a patch, `feat:` for a minor, `!` or `BREAKING CHANGE:` for a major), the GitHub Actions workflow builds for Windows and Linux, then waits for an approval on the `release` environment (Settings → Environments, with a required reviewer) before it creates the `vX.Y.Z` tag and publishes the release with its packages and notes. Approve before merging anything else: once `main` has moved on, that run publishes nothing and the next one asks again. Other commit types, and messages that are not [conventional](https://www.conventionalcommits.org/), release nothing. GitHub's default `Merge pull request #N` message is not conventional: squash the pull request under its title, or, to keep the history when merging from upstream, give the merge commit a title such as `feat: sync upstream`. The version in `package.json` is not updated; the workflow sets it in the packages.

If publication fails after the tag was pushed, delete the draft release and the tag, then re-run all jobs of the latest run on `main`: a run for an older commit publishes nothing. For the same reason, avoid `[skip ci]` on `main` while a release is building; the next push catches up.

### Project structure

```
main.js            Electron main process
preload.js         Context bridge (IPC bindings)
db.js              SQLite session cache and metadata
harnesses/         Per-CLI modules (claude, codex) and registry
public/            Renderer (HTML/CSS/JS)
templates/         Built-in project templates (feature, research, customer)
workers/           Background workers
scripts/           Build and postinstall scripts
test/              Node test suite (npm test)
build/             Icons, entitlements, screenshots, builder resources
.github/workflows/ CI/CD
```

## Further reading

- [`docs/customizing-colors.md`](docs/customizing-colors.md) — changing the app's colors and applying a light theme (in French).

## License

MIT. See [LICENSE](LICENSE).
