// The working directory as the base of a project: creation, its date, the
// sessions filed through it as they are indexed or launched, removal, batch
// filing and the generated brief.
//
// Runs against the real db.js. better-sqlite3 is built for Electron's ABI, so
// each test runs this file again under Electron-as-Node, on its own data dir.

const nodeTest = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const vm = require('vm');
const { spawnSync } = require('child_process');

const INNER = process.env.SWITCHBOARD_WORKDIR_TEST;

function test(name, options, fn) {
  const run = typeof options === 'function' ? options : fn;
  const opts = typeof options === 'function' ? {} : options;
  if (INNER) {
    if (INNER === name) nodeTest(name, run);
    return;
  }
  nodeTest(name, opts, () => {
    // Removed here: under Electron, rmSync fails on git's read-only objects.
    const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'switchboard-workdir-'));
    try {
      const r = spawnSync(require('electron'), [__filename], {
        env: {
          ...process.env, ELECTRON_RUN_AS_NODE: '1', SWITCHBOARD_DATA_DIR: path.join(scratch, 'data'),
          SWITCHBOARD_WORKDIR_TEST: name, NODE_TEST_CONTEXT: '',
        },
        encoding: 'utf8',
      });
      assert.equal(r.status, 0, `${r.stdout}\n${r.stderr}`);
      assert.match(r.stdout, /pass 1\b/, r.stdout);
    } finally { fs.rmSync(scratch, { recursive: true, force: true }); }
  });
}

process.env.GIT_CONFIG_GLOBAL = '/dev/null';
process.env.GIT_CONFIG_NOSYSTEM = '1';

const haveGit = spawnSync('git', ['--version'], { encoding: 'utf8' }).status === 0;
const skipGit = { skip: !haveGit && 'git not installed' };
const LATER = '2099-01-01T00:00:00.000Z';
const BEFORE = '2000-01-01T00:00:00.000Z';
const quiet = { info() {}, error() {}, debug() {} };

function setup(t) {
  const db = require('../db');
  const cache = require('../session-cache');
  const projects = require('../projects');
  const { encodeProjectPath } = require('../encode-project-path');
  const scratch = path.dirname(process.env.SWITCHBOARD_DATA_DIR);
  fs.mkdirSync(path.join(scratch, 'work'));
  const base = fs.realpathSync(path.join(scratch, 'work'));
  t.after(() => db.closeDb());
  const transcripts = path.join(base, 'transcripts');
  fs.mkdirSync(transcripts);
  db.setSetting('global', { projectsRoot: path.join(base, 'projects') });
  cache.init({ PROJECTS_DIR: transcripts, activeSessions: new Map(), getMainWindow: () => null, log: quiet, db });
  let notified = 0;
  projects.init({
    db, log: quiet,
    buildProjectsFromCache: cache.buildProjectsFromCache,
    notifyRendererProjectsChanged: () => { notified++; },
  });

  const dir = (...parts) => {
    const p = path.join(base, ...parts);
    fs.mkdirSync(p, { recursive: true });
    return p;
  };
  // Write a Claude transcript and index it, as the watcher does.
  const index = (id, cwd, { created = LATER, forkedFrom } = {}) => {
    const folder = encodeProjectPath(cwd);
    fs.mkdirSync(path.join(transcripts, folder), { recursive: true });
    const file = path.join(transcripts, folder, `${id}.jsonl`);
    fs.writeFileSync(file, JSON.stringify({
      type: 'user', cwd, sessionId: id, timestamp: created,
      ...(forkedFrom ? { forkedFrom: { sessionId: forkedFrom } } : {}),
      message: { role: 'user', content: `hello ${id}` },
    }) + '\n');
    cache.refreshFolder(folder);
    assert.ok(db.getCachedSession(id), `${id} was indexed`);
    return file;
  };
  // A cache row nothing has classified yet (indexed by an earlier build, say).
  const seed = (id, projectPath, { created = LATER, runtime = 'claude' } = {}) => db.upsertCachedSessions([{
    sessionId: id, folder: encodeProjectPath(projectPath), projectPath, summary: id, firstPrompt: id,
    created, modified: created, messageCount: 1, runtime,
  }]);
  const filed = (id) => db.getMeta(id)?.projectId || null;
  const create = async (name, folder, extra = {}) => {
    const result = await projects.createProject({ name, folders: [{ path: folder }], workingDirectory: folder, ...extra });
    assert.equal(result.ok, true, result.error);
    return result.project;
  };
  const node = (id) => projects.buildProjectTree(true).projects.find(p => p.id === id);
  const inTree = (id) => node(id).sessions.map(s => s.sessionId).sort();
  return { base, db, cache, projects, dir, index, seed, filed, create, node, inTree, notifications: () => notified };
}

function git(cwd, ...args) {
  const r = spawnSync('git', ['-c', 'user.email=t@e.com', '-c', 'user.name=T', '-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
}

function initRepo(dir) {
  git(dir, 'init', '-q', '-b', 'main');
  fs.mkdirSync(path.join(dir, 'sub'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'sub', 'a.txt'), 'a\n');
  git(dir, 'add', '.');
  git(dir, 'commit', '-q', '-m', 'init');
  return dir;
}

function worktreesModule(s) {
  const worktrees = require('../worktrees');
  worktrees.init({ db: s.db, log: quiet, projects: s.projects, codexHome: () => path.join(s.base, 'codex-home') });
  return worktrees;
}

const brief = (project) => fs.readFileSync(path.join(project.root, 'CLAUDE.md'), 'utf8');

test('creating with a working directory records it, its date and a brief naming it', async (t) => {
  const s = setup(t);
  const repo = s.dir('repo');
  const other = s.dir('other');
  const result = await s.projects.createProject({ name: 'P', folders: [{ path: repo }, { path: other }], workingDirectory: repo });
  const p = result.project;
  assert.equal(p.defaultCwd, repo);
  assert.ok(Date.parse(p.workdirSince) <= Date.now());
  const text = brief(p);
  assert.ok(text.includes(`Working directory: ${repo}\nNotes folder: ${p.root}`));
  assert.ok(text.includes(`## Working directory\n${repo} is where`));
  assert.ok(text.includes(`## Attached folders\n`));
  assert.ok(text.includes(`- ${other}\n`) && !text.includes(`- ${repo}\n`));
  assert.ok(!text.includes('This folder is the project') && !text.includes('Project folder:'));
});

test('a working directory must be one of the folders; without one nothing changes', async (t) => {
  const s = setup(t);
  const repo = s.dir('repo');
  const refused = await s.projects.createProject({ name: 'P', folders: [{ path: repo }], workingDirectory: s.dir('elsewhere') });
  assert.match(refused.error, /one of the project folders/);
  assert.equal(s.db.listProjects().length, 0);
  const p = (await s.projects.createProject({ name: 'P', folders: [{ path: repo }] })).project;
  assert.equal(p.defaultCwd, null);
  assert.equal(p.workdirSince, null);
  assert.ok(brief(p).includes(`Project folder: ${p.root}`));
});

test('a "new worktree" working directory is the checkout made, and nothing when it fails', skipGit, async (t) => {
  const s = setup(t);
  const repo = initRepo(s.dir('repo'));
  const p = await s.create('P', repo, { folders: [{ path: repo, mode: 'worktree' }] });
  assert.equal(p.defaultCwd, path.join(p.root, 'repos', 'repo'));
  assert.ok(p.workdirSince && brief(p).includes(`Working directory: ${p.defaultCwd}`));

  const plain = s.dir('plain');
  const failed = await s.projects.createProject({ name: 'Q', folders: [{ path: plain, mode: 'worktree' }], workingDirectory: plain });
  assert.equal(failed.errors.length, 1);
  assert.equal(failed.project.defaultCwd || null, null);
  assert.equal(failed.project.workdirSince, null);
});

test('the date follows the working directory and keeps its value when it is set again', async (t) => {
  const s = setup(t);
  const a = s.dir('a');
  const b = s.dir('b');
  const p = (await s.projects.createProject({ name: 'P', folders: [{ path: a }, { path: b }] })).project;
  const set = (defaultCwd) => s.projects.updateProject(p.id, { defaultCwd }).project.workdirSince;
  const age = () => s.db.updateProject(p.id, { workdirSince: BEFORE });
  assert.ok(set(a));
  age();
  assert.equal(set(a), BEFORE, 'same directory');
  assert.notEqual(set(b), BEFORE);
  assert.equal(set(p.root), null, 'the project folder is not a working directory');
  assert.ok(set(a));
  assert.equal(set(null), null);
  const moved = s.dir('moved');
  set(a);
  age();
  await s.projects.moveFolderPath(p.id, a, moved);
  assert.equal(s.db.getProject(p.id).defaultCwd, moved);
  assert.equal(s.db.getProject(p.id).workdirSince, BEFORE);
});

test('an existing project with a defaultCwd and no date gets the new brief and no session', async (t) => {
  const s = setup(t);
  const repo = s.dir('repo');
  const p = (await s.projects.createProject({ name: 'P', folders: [{ path: repo }] })).project;
  s.db.updateProject(p.id, { defaultCwd: repo });
  assert.ok(brief(p).includes('Project folder:'));
  await s.projects.syncProjectBrief(p.id);
  assert.ok(brief(p).includes(`Working directory: ${repo}`));
  s.index('s1', repo);
  assert.equal(s.filed('s1'), null);
  assert.deepEqual(s.inTree(p.id), []);
  assert.equal(s.projects.launchProjectId('new', repo, { isNew: true }), null);
  assert.equal(s.projects.updateProject(p.id, { defaultCwd: repo }).project.workdirSince, null);
});

test('an undated project sharing a directory with a dated one makes it ambiguous', async (t) => {
  const s = setup(t);
  const repo = s.dir('repo');
  const old = (await s.projects.createProject({ name: 'Old', folders: [{ path: repo }] })).project;
  s.db.updateProject(old.id, { defaultCwd: repo });
  const recent = await s.create('New', repo);
  s.index('s1', repo);
  s.index('s2', s.dir('repo', 'sub'));
  assert.deepEqual([s.filed('s1'), s.filed('s2')], [null, null]);
  assert.equal(s.projects.launchProjectId('brand-new', repo, { isNew: true }), null);
  s.projects.updateProject(old.id, { status: 'done' });
  assert.deepEqual([s.filed('s1'), s.filed('s2')], [recent.id, recent.id]);
});

test('a .git file only counts as a worktree when the repository points back to it', skipGit, async (t) => {
  const s = setup(t);
  const { directoryMatch, realOrResolved } = require('../project-membership');
  const repo = initRepo(s.dir('repo'));
  const wt = path.join(s.base, 'wt');
  const relative = path.join(s.base, 'relative');
  git(repo, 'worktree', 'add', '-q', '-b', 'feat', wt);
  git(repo, 'worktree', 'add', '-q', '-b', 'rel', relative);
  const admin = path.join(repo, '.git', 'worktrees', 'relative');
  // What worktree.useRelativePaths writes, on both sides.
  const rel = (from, to) => path.relative(from, to).split(path.sep).join('/');
  // Git hides the file on Windows, and a hidden file cannot be truncated.
  fs.unlinkSync(path.join(relative, '.git'));
  fs.writeFileSync(path.join(relative, '.git'), `gitdir: ${rel(relative, admin)}\n`);
  fs.writeFileSync(path.join(admin, 'gitdir'), `${rel(admin, path.join(relative, '.git'))}\n`);

  // Borrows a real worktree's admin folder.
  const copied = s.dir('copied');
  fs.copyFileSync(path.join(wt, '.git'), path.join(copied, '.git'));
  // Its own admin folder, outside <commondir>/worktrees, claiming the repository.
  const forged = s.dir('forged');
  const fake = s.dir('fake-admin');
  fs.writeFileSync(path.join(forged, '.git'), `gitdir: ${fake}\n`);
  fs.writeFileSync(path.join(fake, 'commondir'), `${path.join(repo, '.git')}\n`);
  fs.writeFileSync(path.join(fake, 'gitdir'), `${path.join(forged, '.git')}\n`);

  const match = (dir) => directoryMatch(realOrResolved(dir), repo);
  assert.deepEqual([wt, relative, copied, forged].map(match), ['worktree', 'worktree', null, null]);
  if (process.platform === 'win32') assert.equal(directoryMatch(realOrResolved(wt), repo.toUpperCase()), 'worktree');

  const p = await s.create('P', repo);
  s.index('real', wt);
  s.index('copied', copied);
  s.index('forged', forged);
  assert.deepEqual([s.filed('real'), s.filed('copied'), s.filed('forged')], [p.id, null, null]);
});

test('sessions created since then are filed as they are indexed, others are not', async (t) => {
  const s = setup(t);
  const repo = s.dir('repo');
  const p = await s.create('P', repo);
  const before = s.notifications();
  s.index('here', repo);
  s.index('below', s.dir('repo', 'deep', 'er'));
  s.index('old', repo, { created: BEFORE });
  s.index('sibling', s.dir('repo-2'));
  assert.deepEqual([s.filed('here'), s.filed('below'), s.filed('old'), s.filed('sibling')], [p.id, p.id, null, null]);
  assert.equal(s.notifications(), before, 'filing notifies nobody: no loop');
  assert.deepEqual(s.inTree(p.id), ['below', 'here']);
  assert.equal(s.projects.launchProjectId('here', repo), p.id);
  assert.equal(s.projects.launchProjectId('old', repo), null);
  assert.equal(s.projects.launchProjectId('unindexed', repo), null, 'unknown date');
  assert.equal(s.filed('unindexed'), null);
  assert.equal(s.projects.launchProjectId('brand-new', repo, { isNew: true }), p.id);
  assert.equal(s.filed('brand-new'), p.id, 'recorded at launch');
  const ctx = s.projects.launchContext(p.id, repo);
  assert.deepEqual(ctx.addDirs, [p.root]);
  assert.equal(ctx.env.CLAUDE_CODE_ADDITIONAL_DIRECTORIES_CLAUDE_MD, '1');
});

test('the tree shows recorded filings only', async (t) => {
  const s = setup(t);
  const repo = s.dir('repo');
  const p = await s.create('P', repo);
  s.seed('s1', repo);
  assert.deepEqual(s.inTree(p.id), []);
});

test('filing never overwrites a filing or a removal made meanwhile', async (t) => {
  const s = setup(t);
  const { fileSessions, createWorkdirMatcher } = require('../project-membership');
  const repo = s.dir('repo');
  const p = await s.create('P', repo);
  const q = (await s.projects.createProject({ name: 'Q' })).project;
  s.seed('gone', repo);
  s.seed('moved', repo);
  s.seed('free', repo);
  const racing = {
    ...s.db,
    assignFreeSessions: (...args) => {
      s.db.setSessionAssignment('gone', null, null, { exclude: true });
      s.db.setSessionAssignment('moved', q.id, null);
      return s.db.assignFreeSessions(...args);
    },
  };
  assert.equal(fileSessions(racing), 1);
  assert.deepEqual([s.filed('gone'), s.filed('moved'), s.filed('free')], [null, q.id, p.id]);
  assert.equal(s.db.getMeta('gone').projectExcluded, 1);
  const match = createWorkdirMatcher(s.db.listProjects());
  assert.equal(match({ projectPath: repo, created: LATER }), p.id);
  assert.equal(match({ projectPath: repo, created: LATER, type: 'terminal' }), null);
  assert.equal(match({ projectPath: repo, created: null }), null);
});

test('on Windows the directory matches whatever the case and separators', { skip: process.platform !== 'win32' }, async (t) => {
  const s = setup(t);
  const repo = s.dir('Repo');
  const p = await s.create('P', repo);
  s.seed('s1', repo.toUpperCase().replace(/\\/g, '/'));
  s.projects.recordWorkdirSessions();
  assert.deepEqual(s.inTree(p.id), ['s1']);
});

test('two active projects on one directory take nothing; a done one does not count', async (t) => {
  const s = setup(t);
  const repo = s.dir('repo');
  const a = await s.create('A', repo);
  const b = await s.create('B', repo);
  s.index('s1', repo);
  assert.equal(s.filed('s1'), null);
  assert.equal(s.projects.launchProjectId('s1', repo), null);
  s.projects.assignSession('s1', b.id, null);
  assert.deepEqual(s.inTree(b.id), ['s1'], 'explicit filing wins');
  s.index('s2', repo);
  s.projects.updateProject(b.id, { status: 'done' });
  assert.deepEqual(s.inTree(a.id), ['s2']);
});

test('reactivating a finished project leaves the other one its sessions', async (t) => {
  const s = setup(t);
  const repo = s.dir('repo');
  const a = await s.create('A', repo);
  const b = await s.create('B', repo);
  s.projects.updateProject(b.id, { status: 'done' });
  s.seed('s1', repo);
  s.projects.updateProject(b.id, { status: 'active' });
  assert.equal(s.filed('s1'), a.id);
  assert.deepEqual([s.inTree(a.id), s.inTree(b.id)], [['s1'], []]);
});

test('finishing a project or changing its directory keeps the sessions it had', async (t) => {
  const s = setup(t);
  const repo = s.dir('repo');
  const next = s.dir('next');
  const p = await s.create('P', repo);
  s.seed('s1', repo);
  s.db.upsertProjectFolder({ projectId: p.id, path: next, mode: 'in-place', sortOrder: 1 });
  const changed = s.projects.updateProject(p.id, { defaultCwd: next });
  assert.equal(changed.ok, true, changed.error);
  assert.equal(s.filed('s1'), p.id);
  s.seed('s2', next);
  s.projects.updateProject(p.id, { status: 'done' });
  s.index('s3', s.dir('next', 'sub'));
  assert.deepEqual(s.inTree(p.id), ['s1', 's2']);
});

test('moving the folder keeps the sessions in the project', async (t) => {
  const s = setup(t);
  const repo = s.dir('repo');
  const p = await s.create('P', repo);
  s.seed('s1', repo);
  await s.projects.moveFolderPath(p.id, repo, s.dir('moved'));
  assert.deepEqual(s.inTree(p.id), ['s1']);
});

test('moving or removing a worktree keeps its sessions in the project', skipGit, async (t) => {
  const s = setup(t);
  const worktrees = worktreesModule(s);
  const repo = initRepo(s.dir('repo'));
  const wt = path.join(s.base, 'wt');
  git(repo, 'worktree', 'add', '-q', '-b', 'feat', wt);
  const p = await s.create('P', repo);
  s.seed('s1', wt);
  const moved = path.join(s.base, 'moved');
  const result = await worktrees.moveWorktree(p.id, wt, moved);
  assert.equal(result.ok, true, result.error);
  assert.equal(s.filed('s1'), p.id);
  s.seed('s2', moved);
  const removed = await worktrees.removeWorktree(p.id, moved, { force: true });
  assert.equal(removed.ok, true, removed.error);
  assert.deepEqual(s.inTree(p.id), ['s1', 's2']);
});

test('hidden folders, disabled CLIs and archived sessions are filed before the rule changes', skipGit, async (t) => {
  const s = setup(t);
  const worktrees = worktreesModule(s);
  const repo = initRepo(s.dir('repo'));
  const next = s.dir('next');
  const wt = path.join(s.base, 'wt');
  git(repo, 'worktree', 'add', '-q', '-b', 'feat', wt);
  const p = await s.create('P', repo);
  const q = await s.create('Q', next);
  const hidden = s.dir('repo', 'hidden');
  s.db.setSetting('global', {
    ...s.db.getSetting('global'), hiddenProjects: [hidden, wt], disabledHarnesses: ['codex'],
  });
  s.seed('hidden', hidden);
  s.seed('codex', repo, { runtime: 'codex' });
  s.seed('archived', repo);
  s.db.setArchived('archived', 1);
  s.seed('in-wt', wt);
  assert.equal((await worktrees.removeWorktree(p.id, wt, { force: true })).ok, true);
  assert.equal(s.filed('in-wt'), p.id);
  s.db.upsertProjectFolder({ projectId: p.id, path: s.dir('third'), mode: 'in-place', sortOrder: 1 });
  s.projects.updateProject(p.id, { defaultCwd: s.dir('third') });
  assert.deepEqual([s.filed('hidden'), s.filed('codex'), s.filed('archived')], [p.id, p.id, p.id]);
  s.db.setSetting('global', { ...s.db.getSetting('global'), hiddenProjects: [next] });
  s.seed('q1', next);
  s.projects.updateProject(q.id, { status: 'done' });
  assert.equal(s.filed('q1'), q.id);
});

test('a removed session stays out until it is filed again, and its fork too', async (t) => {
  const s = setup(t);
  const repo = s.dir('repo');
  const p = await s.create('P', repo);
  s.index('s1', repo);
  s.projects.assignSession('s1', null, null);
  s.index('s1', repo);
  s.projects.recordWorkdirSessions();
  assert.deepEqual(s.inTree(p.id), []);
  assert.equal(s.projects.launchProjectId('s1', repo), null);
  assert.equal(s.projects.launchProjectId('fork', repo, { isNew: true, forkFrom: 's1' }), null);
  assert.equal(s.db.getMeta('fork').projectExcluded, 1);
  s.projects.assignSession('s1', p.id, null);
  assert.equal(s.db.getMeta('s1').projectExcluded, 0);
  assert.deepEqual(s.inTree(p.id), ['s1']);
});

test('the real id of a codex fork keeps the removal of the session it forks', async (t) => {
  const s = setup(t);
  const repo = s.dir('repo');
  await s.create('P', repo);
  s.index('source', repo);
  s.projects.assignSession('source', null, null);
  assert.equal(s.projects.launchProjectId('temp', repo, { isNew: true, forkFrom: 'source' }), null);

  // resolvePendingLaunches as main.js has it, on the real database.
  const source = fs.readFileSync(path.join(__dirname, '..', 'main.js'), 'utf8').replace(/\r\n/g, '\n');
  const start = source.indexOf('function resolvePendingLaunches(');
  const end = source.indexOf('\n}\n', start) + 3;
  assert.ok(start > 0 && end > start);
  const session = { pendingLaunch: {}, runtime: 'codex', projectId: null };
  vm.runInNewContext(`${source.slice(start, end)}\nresolvePendingLaunches(['rollout']);`, {
    activeSessions: new Map([['temp', session]]),
    getHarness: () => ({ matchesLaunch: () => true, readLaunchSignals: () => ({ sessionId: 'real' }) }),
    moveSessionAssignment: s.db.moveSessionAssignment,
    rekeyPlanLinks: s.db.rekeyPlanLinks,
    dbModule: s.db, log: quiet, mainWindow: null,
  });
  assert.equal(s.db.getMeta('real').projectExcluded, 1);
  s.index('real', repo);
  assert.equal(s.filed('real'), null);
});

test('a fork of an older session counts from its own creation, at launch and when indexed', async (t) => {
  const s = setup(t);
  const repo = s.dir('repo');
  s.index('source', repo, { created: BEFORE });
  const p = await s.create('P', repo);
  assert.equal(s.projects.launchProjectId('temp', repo, { isNew: true, forkFrom: 'source' }), p.id);
  assert.equal(s.filed('temp'), p.id);
  // Its transcript repeats the history of the source, dates included.
  s.index('forked', repo, { created: BEFORE, forkedFrom: 'source' });
  s.index('copy', repo, { created: BEFORE });
  assert.equal(s.db.getCachedSession('forked').created, BEFORE);
  assert.deepEqual([s.filed('forked'), s.filed('copy'), s.filed('source')], [p.id, null, null]);
  assert.equal(s.projects.launchProjectId('forked', repo), p.id);
  assert.deepEqual(s.inTree(p.id), ['forked']);
});

test('a linked worktree of the repository joins, at the equivalent subfolder only', skipGit, async (t) => {
  const s = setup(t);
  const repo = initRepo(s.dir('repo'));
  const wt = path.join(s.base, 'wt');
  git(repo, 'worktree', 'add', '-q', '-b', 'feat', wt);
  const sub = path.join(repo, 'sub');
  const p = await s.create('P', sub, { folders: [{ path: sub }] });
  s.index('in', path.join(wt, 'sub'));
  s.index('root', wt);
  s.index('unrelated', initRepo(s.dir('unrelated')));
  assert.deepEqual(s.inTree(p.id), ['in']);

  // A project on the worktree itself takes its own sessions, not the main checkout's.
  const q = await s.create('Q', wt);
  s.index('root2', wt);
  s.index('main', repo);
  assert.deepEqual(s.inTree(q.id), ['root2']);
  assert.deepEqual(s.inTree(p.id), ['in']);
});

test('a directory match beats a worktree match', skipGit, async (t) => {
  const s = setup(t);
  const repo = initRepo(s.dir('repo'));
  const wt = path.join(s.base, 'wt');
  git(repo, 'worktree', 'add', '-q', '-b', 'feat', wt);
  const a = await s.create('A', repo);
  const b = await s.create('B', wt);
  s.index('s1', wt);
  assert.deepEqual([s.inTree(a.id), s.inTree(b.id)], [[], ['s1']]);
});

test('the folder holding the working directory cannot be detached, with no partial effect', async (t) => {
  const s = setup(t);
  const repo = s.dir('repo');
  const p = await s.create('P', repo);
  const before = s.db.getProject(p.id);
  const refused = await s.projects.detachFolder(p.id, repo);
  assert.equal(refused.code, 'WORKDIR');
  assert.match(refused.error, /working directory/);
  assert.deepEqual(s.db.getProject(p.id), before);
  assert.equal(s.db.listProjectFolders(p.id).length, 1);
  s.projects.updateProject(p.id, { defaultCwd: null });
  assert.equal((await s.projects.detachFolder(p.id, repo)).ok, true);
  assert.equal(s.db.listProjectFolders(p.id).length, 0);
});

test('pruning reports the stale worktree holding the working directory', skipGit, async (t) => {
  const s = setup(t);
  const worktrees = worktreesModule(s);
  const repo = initRepo(s.dir('repo'));
  const p = (await s.projects.createProject({ name: 'P', folders: [{ path: repo }] })).project;
  const made = await worktrees.createWorktree(p.id, { repoPath: repo, mode: 'new', branch: 'base', attach: true });
  const wt = made.worktree.path;
  s.projects.updateProject(p.id, { defaultCwd: wt });
  s.seed('s1', wt);
  fs.rmSync(wt, { recursive: true, force: true });
  const result = await worktrees.pruneWorktrees(p.id, repo, { detachStale: true });
  assert.equal(result.code, 'WORKDIR');
  assert.match(result.error, /working directory/);
  assert.deepEqual([result.pruned, result.detached], [0, 0]);
  assert.ok(s.db.listProjectFolders(p.id).some(f => f.path === wt));
  assert.equal(s.filed('s1'), p.id, 'filed while git still knew the worktree');
});

test('assignSessions files a batch once, skipping sessions filed elsewhere or unknown', async (t) => {
  const s = setup(t);
  const repo = s.dir('repo');
  const a = (await s.projects.createProject({ name: 'A' })).project;
  const b = (await s.projects.createProject({ name: 'B' })).project;
  s.seed('s1', repo);
  s.seed('s2', repo);
  s.seed('taken', repo);
  s.seed('under-a', path.join(a.root, 'x'));
  s.projects.assignSession('taken', a.id, null);
  const before = s.notifications();
  const result = s.projects.assignSessions(b.id, ['s1', 's2', 's2', 'taken', 'under-a', 'ghost']);
  assert.deepEqual(result, { ok: true, assigned: 2, ignored: 3 });
  assert.equal(s.notifications(), before + 1);
  assert.equal(s.filed('taken'), a.id);
  assert.deepEqual(s.inTree(a.id), ['taken', 'under-a']);
  assert.match(s.projects.assignSessions('nope', []).error, /not found/);
  for (const bad of [null, 's1', [1], [''], ['x'.repeat(201)]]) {
    assert.match(s.projects.assignSessions(b.id, bad).error, /session ids/);
  }
});

test('sessionCandidates lists a directory\'s sessions, whatever their date', skipGit, async (t) => {
  const s = setup(t);
  const repo = initRepo(s.dir('repo'));
  const wt = path.join(s.base, 'wt');
  git(repo, 'worktree', 'add', '-q', '-b', 'feat', wt);
  const a = (await s.projects.createProject({ name: 'A' })).project;
  s.seed('old', repo, { created: BEFORE });
  s.seed('wt', wt, { created: null });
  s.seed('sub', path.join(repo, 'sub'));
  s.seed('taken', repo);
  s.seed('far', s.dir('far'));
  s.seed('archived', repo);
  s.db.setArchived('archived', 1);
  s.projects.assignSession('taken', a.id, null);
  const result = s.projects.sessionCandidates(repo);
  assert.deepEqual(result.sessionIds.sort(), ['archived', 'old', 'sub', 'wt']);
  assert.equal(result.assignedElsewhere, 1);
  assert.match(s.projects.sessionCandidates('relative').error, /directory/);

  // In a project through its folder alone: not offered either.
  const under = s.projects.sessionCandidates(path.dirname(a.root));
  s.seed('under-a', a.root);
  const again = s.projects.sessionCandidates(path.dirname(a.root));
  assert.ok(!again.sessionIds.includes('under-a'));
  assert.equal(again.assignedElsewhere, under.assignedElsewhere + 1);
});

test('the indexing worker files what it indexes', async (t) => {
  const s = setup(t);
  const { SessionIndexer } = require('../session-indexer');
  const { encodeProjectPath } = require('../encode-project-path');
  const repo = s.dir('repo');
  const p = await s.create('P', repo);
  const folder = encodeProjectPath(repo);
  const file = path.join(s.dir('transcripts', folder), 'from-worker.jsonl');
  fs.writeFileSync(file, JSON.stringify({
    type: 'user', cwd: repo, timestamp: LATER, message: { role: 'user', content: 'hi' },
  }) + '\n');
  const indexer = new SessionIndexer({ projectsDir: path.join(s.base, 'transcripts') });
  // The worker is unref'd: something has to keep the process up while it reads.
  const alive = setInterval(() => {}, 1000);
  try {
    const result = await indexer.folder(folder);
    assert.ok(!result.error, result.error);
  } finally {
    clearInterval(alive);
    await indexer.close();
  }
  assert.equal(s.filed('from-worker'), p.id);
});

// Cache rows with a transcript each, older than the file: what makes the
// matcher open it to look for a fork.
function oldRows(s, prefix, cwd, count) {
  return Array.from({ length: count }, (_, i) => {
    const sessionFile = path.join(s.base, `${prefix}${i}.jsonl`);
    fs.writeFileSync(sessionFile, JSON.stringify({ type: 'user', cwd, timestamp: BEFORE }) + '\n');
    return { sessionId: `${prefix}${i}`, projectPath: cwd, created: BEFORE, sessionFile, runtime: 'claude' };
  });
}

function countOpens(run) {
  const original = fs.openSync;
  let count = 0;
  fs.openSync = (file, ...args) => {
    if (String(file).endsWith('.jsonl')) count++;
    return original(file, ...args);
  };
  try { run(); } finally { fs.openSync = original; }
  return count;
}

test('transcripts are read only where they can change the answer, once, and outside the write lock', async (t) => {
  const s = setup(t);
  const { fileSessions } = require('../project-membership');
  const repo = s.dir('repo');
  await s.create('P', repo);
  const foreign = oldRows(s, 'foreign', s.dir('elsewhere'), 5);
  assert.equal(countOpens(() => fileSessions(s.db, foreign)), 0);
  const own = oldRows(s, 'own', repo, 3);
  let locked = false;
  const db = {
    ...s.db,
    withImmediateTransaction: (fn) => s.db.withImmediateTransaction(() => {
      locked = true;
      try { return fn(); } finally { locked = false; }
    }),
  };
  const open = fs.openSync;
  fs.openSync = (...args) => { assert.equal(locked, false); return open(...args); };
  try {
    assert.equal(countOpens(() => fileSessions(db, own)), 3);
    assert.equal(countOpens(() => fileSessions(db, own)), 0, 'unchanged files are not read again');
  } finally { fs.openSync = open; }
  fs.appendFileSync(own[0].sessionFile, '{}\n');
  assert.equal(countOpens(() => fileSessions(db, own)), 1);
});

test('a date later than the session on one of two directories does not hide the ambiguity', async (t) => {
  const s = setup(t);
  const repo = s.dir('repo');
  const a = await s.create('A', repo);
  const b = await s.create('B', repo);
  s.db.updateProject(a.id, { workdirSince: '1990-01-01T00:00:00.000Z' });
  // A fork of an older session: its own file is newer than the date of A only.
  const [plain, fork] = oldRows(s, 'x', repo, 2);
  fs.writeFileSync(fork.sessionFile, JSON.stringify({
    type: 'user', cwd: repo, timestamp: BEFORE, forkedFrom: { sessionId: 'source' },
  }) + '\n');
  s.db.updateProject(b.id, { workdirSince: new Date(Date.now() - 60000).toISOString() });
  s.db.upsertCachedSessions([plain, fork].map(r => ({
    ...r, folder: 'f', summary: r.sessionId, firstPrompt: r.sessionId, modified: r.created, messageCount: 1,
  })));
  s.projects.recordWorkdirSessions();
  assert.equal(s.filed(plain.sessionId), a.id, 'older than B: A alone');
  assert.equal(s.filed(fork.sessionId), null, 'as young as its file: both');
});

test('a rule changed while matching is matched again', async (t) => {
  const s = setup(t);
  const { fileSessions } = require('../project-membership');
  const repo = s.dir('repo');
  const p = await s.create('P', repo);
  s.seed('s1', repo);
  let first = true;
  const db = {
    ...s.db,
    getAllCached: () => {
      const rows = s.db.getAllCached();
      if (first) { first = false; s.db.updateProject(p.id, { status: 'done' }); }
      return rows;
    },
  };
  assert.equal(fileSessions(db), 0);
  assert.equal(s.filed('s1'), null);
});

test('the startup catch-up files what indexing missed and refreshes only then', async (t) => {
  const s = setup(t);
  const repo = s.dir('repo');
  const p = await s.create('P', repo);
  s.seed('s1', repo);
  const before = s.notifications();
  s.projects.catchUpWorkdirSessions();
  assert.equal(s.filed('s1'), p.id);
  assert.equal(s.notifications(), before + 1);
  s.projects.catchUpWorkdirSessions();
  assert.equal(s.notifications(), before + 1);
});

test('indexing files a session once its cache write is committed', async (t) => {
  const s = setup(t);
  const repo = s.dir('repo');
  const p = await s.create('P', repo);
  let locked = false;
  const seen = [];
  const PROJECTS_DIR = path.join(s.base, 'transcripts');
  s.cache.init({
    PROJECTS_DIR, activeSessions: new Map(), getMainWindow: () => null, log: quiet,
    db: {
      ...s.db,
      listProjects: () => { seen.push(locked); return s.db.listProjects(); },
      withImmediateTransaction: (fn) => s.db.withImmediateTransaction(() => {
        const outer = locked;
        locked = true;
        try { return fn(); } finally { locked = outer; }
      }),
    },
  });
  s.index('s1', repo);
  assert.equal(s.filed('s1'), p.id);
  // Matched without the lock, then checked again under it.
  assert.deepEqual(seen, [false, true]);
});

test('a .git file never makes the app touch a network path', { skip: process.platform !== 'win32' }, (t) => {
  const { directoryMatch } = require('../project-membership');
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'sb-unc-')));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const base = path.join(root, 'base');
  fs.mkdirSync(path.join(base, '.git'), { recursive: true });
  const share = '\\\\sb-invalid-host\\share';
  const checkout = (name, admin, files) => {
    const dir = path.join(root, name);
    fs.mkdirSync(dir);
    fs.writeFileSync(path.join(dir, '.git'), `gitdir: ${admin}\n`);
    if (files) fs.mkdirSync(admin, { recursive: true });
    for (const [file, text] of Object.entries(files || {})) fs.writeFileSync(path.join(admin, file), text);
    return dir;
  };
  const dirs = [
    checkout('gitdir', `${share}\\repo`),
    checkout('slashes', '//sb-invalid-host/share/repo'),
    checkout('common', path.join(root, 'admin'), { commondir: `${share}\\repo` }),
    checkout('back', path.join(base, '.git', 'worktrees', 'back'), { commondir: '../..', gitdir: `${share}\\x\\.git` }),
  ];
  const touched = [];
  for (const name of ['statSync', 'readFileSync', 'realpathSync']) {
    const real = fs[name];
    t.mock.method(fs, name, (p, ...rest) => {
      if (String(p).includes('sb-invalid-host')) { touched.push(String(p)); throw new Error('network path'); }
      return real(p, ...rest);
    });
  }
  assert.deepEqual(dirs.map(d => directoryMatch(d, base)), [null, null, null, null]);
  assert.deepEqual(touched, []);
});
