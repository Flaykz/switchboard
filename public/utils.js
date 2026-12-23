// --- Utility functions (shared across renderer modules) ---

/**
 * Shorten a project path for display: its last two segments.
 *
 * Splits on both separators. projectPath comes from a session's `cwd`, which on
 * Windows is backslash-separated — splitting on '/' alone finds no separator, so
 * every "short" label rendered the entire path.
 */
function shortProjectPath(projectPath) {
  if (!projectPath) return '';
  return projectPath.split(/[\\/]/).filter(Boolean).slice(-2).join('/');
}

// Session dialogs, schedules and global settings share the same CLI choices.
const { PERMISSION_MODES, CODEX_SANDBOX_MODES, CODEX_APPROVAL_POLICIES } = SessionConfig;

// Mirror Claude CLI's project-folder naming. Must stay in sync with
// encode-project-path.js (main process). Reverse-engineered from claude CLI 2.1.126.
function encodeProjectPath(projectPath) {
  const sanitized = projectPath.replace(/[^a-zA-Z0-9]/g, '-');
  if (sanitized.length <= 200) return sanitized;
  let h = 0;
  for (let i = 0; i < projectPath.length; i++) {
    h = (h << 5) - h + projectPath.charCodeAt(i) | 0;
  }
  return sanitized.slice(0, 200) + '-' + Math.abs(h).toString(36);
}

function cleanDisplayName(name) {
  if (!name) return name;
  const prefix = 'Implement the following plan:';
  if (name.startsWith(prefix)) name = name.slice(prefix.length).trim();
  // Strip XML/HTML-like tags (e.g. <command>, </message>, <system-reminder>)
  name = name.replace(/<\/?[a-zA-Z][a-zA-Z0-9_-]*(?:\s[^>]*)?\/?>/g, ' ');
  // Collapse multiple spaces and trim
  name = name.replace(/\s+/g, ' ').trim();
  return name;
}

function formatDate(date) {
  const now = new Date();
  const diff = now - date;
  const mins = Math.floor(diff / 60000);
  const hours = Math.floor(diff / 3600000);
  const days = Math.floor(diff / 86400000);

  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins}m ago`;
  if (hours < 24) return `${hours}h ago`;
  if (days < 7) return `${days}d ago`;
  return date.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
}

function escapeHtml(str) {
  const div = document.createElement('div');
  div.textContent = str;
  return div.innerHTML;
}

// Markdown may come from a shared repository, so its HTML is untrusted.
const MARKDOWN_SANITIZE_OPTIONS = {
  USE_PROFILES: { html: true },
  // Page-wide or overlay styling (the app styles some ids), and forms that submit elsewhere.
  FORBID_TAGS: ['style', 'form'],
  FORBID_ATTR: ['style', 'srcset', 'id'],
  // DOMPurify's default list, minus //host and \\host: the app page is file://,
  // where those are network shares and loading one sends Windows credentials.
  ALLOWED_URI_REGEXP: /^(?![\\/]{2})(?:(?:(?:f|ht)tps?|mailto|tel|callto|sms|cid|xmpp|matrix):|[^a-z]|[a-z+.\-]+(?:[^a-z+.\-:]|$))/i,
};

// The app's own classes would let a document draw a fake overlay or dialog. Only
// the language of a code block is kept.
function keepLanguageClassOnly(node, data) {
  if (data.attrName !== 'class') return;
  data.attrValue = data.attrValue.split(/\s+/).filter(name => name.startsWith('language-')).join(' ');
  if (!data.attrValue) data.keepAttr = false;
}

let markdownHookPurifier = null;

/** Markdown to HTML that is safe for innerHTML. Plain text when it cannot be sanitized. */
function renderMarkdown(text) {
  if (!window.marked || !window.DOMPurify?.isSupported) return `<pre>${escapeHtml(text)}</pre>`;
  if (markdownHookPurifier !== window.DOMPurify) {
    window.DOMPurify.addHook('uponSanitizeAttribute', keepLanguageClassOnly);
    markdownHookPurifier = window.DOMPurify;
  }
  return window.DOMPurify.sanitize(window.marked.parse(text), MARKDOWN_SANITIZE_OPTIONS);
}

// escapeHtml() leaves quotes alone; use this for values inside quoted attributes.
function escapeAttr(str) {
  return String(str == null ? '' : str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function shellEscape(path) {
  return "'" + path.replace(/'/g, "'\\''") + "'";
}
