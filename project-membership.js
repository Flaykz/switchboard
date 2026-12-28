// project-membership.js — which project a session belongs to.
//
// In this order: explicit filing, explicit removal, cwd under a project folder,
// and cwd in a project's working directory (its subfolders, or a linked git
// worktree of the same repository) for sessions created after that directory
// was chosen. The last rule depends on state that changes (the directory, the
// project's status, the checkout), so what it matches is recorded as an
// ordinary filing when the session is seen; the tree never applies it.
//
// Worktrees are recognised by reading the .git file, its commondir and the
// gitdir pointing back: no git process per session.

const fs = require('fs');
const path = require('path');
const { samePath, within } = require('./project-notes');
const { getHarness } = require('./harnesses');

// How long what was read from a directory's .git is trusted.
const GIT_TTL_MS = 10 * 1000;
const GIT_CACHE_MAX = 2000;
const GIT_FILE_MAX_BYTES = 16 * 1024;
const gitCache = new Map(); // directory → { at, info }

// Whether a transcript is a fork, kept while the file has not changed.
const FORK_CACHE_MAX = 20000;
const forkCache = new Map(); // sessionFile → { mtimeMs, size, forked }

// Tries at filing while the rule keeps changing under it.
const FILING_ATTEMPTS = 3;

// realpath of the longest existing ancestor, with the rest joined back on.
// A session cwd may be a directory that no longer exists (a removed worktree),
// and on macOS /var is a symlink to /private/var, so comparing a resolved
// path against a realpath'd root would miss.
function realOrResolved(p) {
  const resolved = path.resolve(p);
  let current = resolved;
  const tail = [];
  for (;;) {
    try { return path.join(fs.realpathSync(current), ...tail); } catch {}
    const parent = path.dirname(current);
    if (parent === current) return resolved;
    tail.unshift(path.basename(current));
    current = parent;
  }
}

function isInside(child, parent) {
  if (child === parent) return true;
  return child.startsWith(parent.endsWith(path.sep) ? parent : parent + path.sep);
}

function readSmallFile(filePath) {
  try {
    const stat = fs.statSync(filePath);
    return stat.isFile() && stat.size <= GIT_FILE_MAX_BYTES ? fs.readFileSync(filePath, 'utf8').trim() : null;
  } catch { return null; }
}

/**
 * Whether a path read from a .git file may be opened. On Windows merely
 * touching \\server\share sends the user's credentials there, so a checkout may
 * only name a network or device path on the share it is on itself.
 */
function mayFollow(target, dir) {
  const root = path.parse(target).root.toLowerCase();
  return !/^[\\/]{2}/.test(root) || root === path.parse(dir).root.toLowerCase();
}

/** What the .git entry of exactly this directory says, or null when it has none. */
function readGitEntry(dir) {
  const entry = path.join(dir, '.git');
  let stat;
  try { stat = fs.statSync(entry); } catch { return null; }
  if (stat.isDirectory()) return { top: dir, commonDir: entry, linked: false };
  const gitdir = readSmallFile(entry)?.match(/^gitdir:\s*(.+)$/m)?.[1];
  if (!gitdir) return null;
  const admin = path.resolve(dir, gitdir.trim());
  if (!mayFollow(admin, dir)) return null;
  // Only a linked worktree has a commondir; a submodule does not.
  const common = readSmallFile(path.join(admin, 'commondir'));
  const commonPath = common ? path.resolve(admin, common) : admin;
  if (!mayFollow(commonPath, dir)) return null;
  const commonDir = realOrResolved(commonPath);
  // `linked` is what the .git file claims, enough to leave checkouts out.
  // `registered`, needed to hand a session to a project, is git's own word.
  return { top: dir, commonDir, linked: !!common, registered: !!common && isRegistered(dir, admin, commonDir) };
}

// The repository lists this directory as one of its worktrees: the admin folder
// is directly under <commondir>/worktrees and its gitdir points back here.
function isRegistered(dir, admin, commonDir) {
  if (!samePath(path.dirname(realOrResolved(admin)), path.join(commonDir, 'worktrees'))) return false;
  const back = readSmallFile(path.join(admin, 'gitdir'));
  if (!back) return false;
  const target = path.resolve(admin, back);
  return mayFollow(target, dir) && samePath(realOrResolved(target), realOrResolved(path.join(dir, '.git')));
}

/** The checkout containing dir: { top, commonDir, linked, registered? }, or null. */
function gitCheckout(dir) {
  const cached = gitCache.get(dir);
  if (cached && Date.now() - cached.at < GIT_TTL_MS) return cached.info;
  const own = readGitEntry(dir);
  const parent = path.dirname(dir);
  const info = own || (parent === dir ? null : gitCheckout(parent));
  if (gitCache.size >= GIT_CACHE_MAX) gitCache.clear();
  gitCache.set(dir, { at: Date.now(), info });
  return info;
}

/**
 * A test for the directories a session starting in cwd must not be handed:
 * another checkout of the repository whose linked worktree it works in. With
 * newWorktree the CLI is about to make that worktree, so every checkout counts,
 * the one cwd is in included. A submodule is a repository of its own.
 */
function otherCheckoutTest(cwd, { newWorktree = false } = {}) {
  const here = gitCheckout(realOrResolved(cwd));
  if (!here || !(here.linked || newWorktree)) return () => false;
  return (dir) => {
    const there = gitCheckout(realOrResolved(dir));
    return !!there && samePath(there.commonDir, here.commonDir)
      && (newWorktree || !samePath(there.top, here.top));
  };
}

/**
 * How cwd belongs to the working directory `base`: 'direct' (in it), 'worktree'
 * (in the same place of a linked worktree of its repository) or null. Both
 * paths are already resolved.
 */
function directoryMatch(cwd, base) {
  if (within(base, cwd)) return 'direct';
  const home = gitCheckout(base);
  if (!home) return null;
  const other = gitCheckout(cwd);
  if (!other?.registered || !samePath(other.commonDir, home.commonDir)) return null;
  return within(path.join(other.top, path.relative(home.top, base)), cwd) ? 'worktree' : null;
}

/**
 * The projects with a say in who a working directory belongs to. One without a
 * date takes no session, but still makes a shared directory ambiguous.
 */
function workdirProjects(projectRows) {
  return projectRows.filter(r => r.status !== 'done' && r.defaultCwd);
}

const isDated = (row) => Number.isFinite(Date.parse(row.workdirSince));

/**
 * A resolver over the project rows as they are now:
 * ({ projectId, projectExcluded, projectPath, created, type }) →
 * { projectId, source: 'assigned' | 'root' | 'workdir' } | null.
 * An unknown creation date never matches a working directory, and neither does
 * a raw terminal. A directory match wins over a worktree match; several active
 * projects at the same level match nothing, dated or not. With workdir: false,
 * only filing
 * and project folders count.
 */
function createResolver(projectRows, { workdir = true } = {}) {
  const ids = new Set(projectRows.map(r => r.id));
  const roots = projectRows.map(r => ({ id: r.id, dir: realOrResolved(r.root) }));
  const workdirs = (workdir ? workdirProjects(projectRows) : [])
    .map(r => ({ id: r.id, dir: realOrResolved(r.defaultCwd), since: Date.parse(r.workdirSince) }));
  const cache = new Map(); // cwd → { real, root, matches: Map<projectId, kind> }

  const locate = (cwd) => {
    let found = cache.get(cwd);
    if (!found) {
      const real = realOrResolved(cwd);
      found = { real, root: roots.find(r => isInside(real, r.dir))?.id || null, matches: null };
      cache.set(cwd, found);
    }
    return found;
  };

  const matchesOf = (location) =>
    (location.matches ||= new Map(workdirs.map(w => [w.id, directoryMatch(location.real, w.dir)])));

  const resolve = (session) => {
    if (session.projectId && ids.has(session.projectId)) return { projectId: session.projectId, source: 'assigned' };
    if (session.projectExcluded || !session.projectPath) return null;
    const location = locate(session.projectPath);
    if (location.root) return { projectId: location.root, source: 'root' };
    const created = Date.parse(session.created);
    if (session.type === 'terminal' || !Number.isFinite(created)) return null;
    const matches = matchesOf(location);
    for (const kind of ['direct', 'worktree']) {
      // An undated project (since is NaN) is never "too recent".
      const hits = workdirs.filter(w => !(created < w.since) && matches.get(w.id) === kind);
      if (hits.length) {
        return hits.length === 1 && Number.isFinite(hits[0].since) ? { projectId: hits[0].id, source: 'workdir' } : null;
      }
    }
    return null;
  };

  // The latest date among the working directories cwd belongs to, whatever the
  // session's own date; null when none applies to it.
  resolve.latestSince = (cwd) => {
    if (!cwd) return null;
    const location = locate(cwd);
    if (location.root) return null;
    const matches = matchesOf(location);
    const dates = workdirs.filter(w => matches.get(w.id) && Number.isFinite(w.since)).map(w => w.since);
    return dates.length ? Math.max(...dates) : null;
  };
  return resolve;
}

// A fork's transcript starts with its source's history, dates included. The
// fork is as old as its own file. The transcript is only read when that could
// change the answer: the session predates `latest`.
function ownCreated(session, latest) {
  const created = Date.parse(session.created);
  if (!session.sessionFile || !(created < latest)) return session.created;
  let stat;
  try { stat = fs.statSync(session.sessionFile); } catch { return session.created; }
  if (!(stat.birthtimeMs > created) || !isFork(session, stat)) return session.created;
  return new Date(stat.birthtimeMs).toISOString();
}

function isFork(session, { mtimeMs, size }) {
  const cached = forkCache.get(session.sessionFile);
  if (cached && cached.mtimeMs === mtimeMs && cached.size === size) return cached.forked;
  const signals = getHarness(session.runtime).readLaunchSignals?.(session.sessionFile);
  if (!signals) return false;
  const forked = !!signals.forkedFrom;
  if (forkCache.size >= FORK_CACHE_MAX) forkCache.clear();
  forkCache.set(session.sessionFile, { mtimeMs, size, forked });
  return forked;
}

/**
 * (session) → the id of the project it joins through a working directory, or
 * null. Returns null instead of a function when no project has one.
 */
function createWorkdirMatcher(projectRows) {
  if (!workdirProjects(projectRows).some(isDated)) return null;
  const resolve = createResolver(projectRows);
  return (session) => {
    const latest = resolve.latestSince(session.projectPath);
    if (latest === null) return null;
    const found = resolve({ ...session, created: ownCreated(session, latest) });
    return found?.source === 'workdir' ? found.projectId : null;
  };
}

// What the rule reads from the project rows.
const ruleKey = (rows) => JSON.stringify(rows.map(r => [r.id, r.root, r.status, r.defaultCwd, r.workdirSince]));

/** Project id → the unfiled sessions its working directory designates. */
function matchSessions(db, projectRows, sessions) {
  const byProject = new Map();
  const match = createWorkdirMatcher(projectRows);
  if (!match) return byProject;
  const meta = sessions ? null : db.getAllMeta();
  for (const session of sessions || db.getAllCached()) {
    const filed = meta ? meta.get(session.sessionId) : db.getMeta(session.sessionId);
    if (filed?.projectId || filed?.projectExcluded) continue;
    const projectId = match(session);
    if (!projectId) continue;
    if (!byProject.has(projectId)) byProject.set(projectId, []);
    byProject.get(projectId).push(session.sessionId);
  }
  return byProject;
}

/**
 * File for good the unfiled sessions that a working directory designates:
 * those just indexed (cache rows), or without them every cached one, whatever
 * is hidden, disabled or archived. A filing or a removal made meanwhile wins.
 * Writes session_meta only and notifies nobody. Returns the number filed.
 *
 * Matching reads files, so it runs outside the write lock. The lock then covers
 * checking that the rule is still the one matched against, and the writes.
 */
function fileSessions(db, sessions = null) {
  for (let attempt = 0; attempt < FILING_ATTEMPTS; attempt++) {
    const rows = db.listProjects();
    const byProject = matchSessions(db, rows, sessions);
    if (!byProject.size) return 0;
    const write = () => {
      if (ruleKey(db.listProjects()) !== ruleKey(rows)) return null;
      let count = 0;
      for (const [id, ids] of byProject) count += db.assignFreeSessions(id, ids, { keepExcluded: true });
      return count;
    };
    const count = db.withImmediateTransaction ? db.withImmediateTransaction(write) : write();
    if (count !== null) return count;
  }
  return 0;
}

module.exports = {
  createResolver, createWorkdirMatcher, fileSessions, directoryMatch, otherCheckoutTest, realOrResolved, isInside,
};
