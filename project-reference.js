// project-reference.js — the line that points a repository's own agent
// guidance (CLAUDE.md / AGENTS.md) at docs/switchboard/instructions.md.
//
// Those files belong to the team: the line is only ever appended, after a
// preview the user agreed to, and their existing bytes are never rewritten.

const fs = require('fs');
const path = require('path');
const projectNotes = require('./project-notes');
const { MAX_BYTES, instructionsStatus } = require('./project-instructions');

const REFERENCE_PATH = 'docs/switchboard/instructions.md';
const REFERENCE_LINE = `Plan et todos du projet : lire et suivre @${REFERENCE_PATH}`;

/**
 * One guidance file of the folder: null when absent. Throws on anything that
 * must not be written through: a broken link, a link out of the repository, a
 * non-file.
 */
function readGuidance(carrier, top, name) {
  const filePath = path.join(carrier, name);
  let link;
  try { link = fs.lstatSync(filePath); } catch (err) {
    if (err.code === 'ENOENT') return null;
    throw err;
  }
  let real;
  try { real = fs.realpathSync.native(filePath); } catch { throw new Error(`${filePath} is a broken link`); }
  if (!projectNotes.within(top, real)) throw new Error(`${filePath} links outside the repository`);
  const stat = fs.statSync(real, { bigint: true });
  if (!stat.isFile()) throw new Error(`${filePath} is not a regular file`);
  if (stat.size > BigInt(MAX_BYTES)) throw new Error(`${filePath} is too large`);
  const content = fs.readFileSync(filePath, 'utf8');
  // UTF-16 or binary: appending UTF-8 bytes would corrupt it.
  if (content.includes('\0')) throw new Error(`${filePath} is not a UTF-8 text file`);
  return { name, filePath, content, isLink: link.isSymbolicLink(), id: `${stat.dev}:${stat.ino}` };
}

/** True when a CLAUDE.md imports AGENTS.md, outside code blocks and spans. */
function importsAgents(content) {
  const prose = content
    .replace(/^[ \t]*(```|~~~)[\s\S]*?(^[ \t]*\1|(?![\s\S]))/gm, '')
    // A span ends within its paragraph: a lone backtick pairs with nothing.
    .replace(/(`+)(?:(?!\r?\n[ \t]*\r?\n)[\s\S])*?\1/g, '');
  return /(^|\s)@(\.\/)?AGENTS\.md(?![\w/-]|\.\w)/.test(prose);
}

/** The guidance files that must carry the line. */
function targetsOf(claude, agents) {
  if (!claude || !agents) return [claude || agents].filter(Boolean);
  if (claude.id === agents.id) return [agents.isLink && !claude.isLink ? claude : agents];
  // A git symlink checked out without link support is a file holding its target.
  if (claude.content.trim() === agents.name) return [agents];
  if (agents.content.trim() === claude.name) return [claude];
  return importsAgents(claude.content) ? [agents] : [claude, agents];
}

/** What appending adds to content, in its line endings and final-newline habit. */
function appendedText(content) {
  const eol = content.includes('\r\n') ? '\r\n' : '\n';
  if (!content.replace(/^\uFEFF/, '')) return REFERENCE_LINE + eol;
  if (!content.endsWith('\n')) return eol + eol + REFERENCE_LINE;
  return (/\n\r?\n$/.test(content) ? '' : eol) + REFERENCE_LINE + eol;
}

/**
 * What adding the reference would do:
 * { ok, done, files: [{ name, action: 'append' | 'create' | 'done', added, seen }] }.
 * `seen` is the file's text (null: no file), to hand back to addReference.
 * instructionsPlanned: instructions.md is about to be written (preview made
 * before the notes move there), so its absence is not a refusal.
 */
function referencePreview(project, folders, { instructionsPlanned = false } = {}) {
  if (!project.notesDir) return { ok: false, error: 'This project keeps its notes in its own folder' };
  const unavailable = projectNotes.notesError(project, folders);
  if (unavailable) return { ok: false, error: unavailable };
  const carrier = projectNotes.notesCarrier(project.notesDir);
  let files;
  try {
    const top = projectNotes.repoTop(fs.realpathSync.native(carrier));
    const targets = targetsOf(readGuidance(carrier, top, 'CLAUDE.md'), readGuidance(carrier, top, 'AGENTS.md'));
    files = targets.length
      ? targets.map(f => f.content.includes(REFERENCE_PATH)
        ? { name: f.name, action: 'done', added: '', seen: f.content }
        : { name: f.name, action: 'append', added: appendedText(f.content), seen: f.content })
      : [
        { name: 'AGENTS.md', action: 'create', added: `${REFERENCE_LINE}\n`, seen: null },
        { name: 'CLAUDE.md', action: 'create', added: '@AGENTS.md\n', seen: null },
      ];
  } catch (err) {
    return { ok: false, error: err.message };
  }
  const done = files.every(f => f.action === 'done');
  if (!done) {
    const instructions = instructionsStatus(project, folders);
    if (!instructions.ok) return instructions;
    if (instructions.state === 'missing' && !instructionsPlanned) {
      return { ok: false, code: 'NO_INSTRUCTIONS', error: 'Create instructions.md first: the reference would point to nothing.' };
    }
  }
  return { ok: true, done, files };
}

/**
 * Add the line as previewed. `shown` is the preview's files: if anything on
 * disk no longer matches it, nothing is written.
 */
function addReference(project, folders, shown) {
  const preview = referencePreview(project, folders);
  if (!preview.ok) return preview;
  const key = (files) => JSON.stringify(files.map(f => [f?.name, f?.action, f?.seen]));
  if (!Array.isArray(shown) || key(shown) !== key(preview.files)) {
    return { ok: false, code: 'CHANGED', error: 'The guidance files changed since they were shown.' };
  }
  const carrier = projectNotes.notesCarrier(project.notesDir);
  const written = [];
  try {
    for (const file of preview.files) {
      if (file.action === 'done') continue;
      const filePath = path.join(carrier, file.name);
      if (file.action === 'create') fs.writeFileSync(filePath, file.added, { encoding: 'utf8', flag: 'wx' });
      else fs.appendFileSync(filePath, file.added, 'utf8');
      written.push(file.name);
    }
  } catch (err) {
    return { ok: false, error: err.message, written };
  }
  return { ok: true, written };
}

module.exports = { REFERENCE_LINE, REFERENCE_PATH, importsAgents, referencePreview, addReference };
