// Does a codex config.toml configure a Windows sandbox?
//
// Without one, codex on Windows silently runs `-s workspace-write` as read-only
// and then refuses --add-dir. This reads just enough TOML to answer that one
// question; whatever it cannot follow counts as "not configured".

const LEGACY_FEATURES = [
  'experimental_windows_sandbox',
  'elevated_windows_sandbox',
  'enable_experimental_windows_sandbox',
];

// Strings and comments are matched as whole tokens, so that a '#', a bracket or
// a fake [windows] header inside one is never read as TOML structure.
const TOKEN_RE = /"""(?:\\[\s\S]|(?!""")[^\\])*"{3,5}|'''(?:(?!''')[\s\S])*'{3,5}|"(?:\\.|[^"\\\n])*"|'[^'\n]*'|#[^\n]*|[[\]{}]|\n|["']/g;

/** One statement per line, without comments; null when the text does not add up. */
function statements(content) {
  let depth = 0;
  let broken = false;
  const flat = content.replace(TOKEN_RE, token => {
    if (token === '"' || token === "'") broken = true; // unterminated string
    else if (token[0] === '#') return '';
    else if (token === '[' || token === '{') depth++;
    else if (token === ']' || token === '}') depth--;
    else if (token === '\n') return depth > 0 ? ' ' : '\n';
    else if (token.startsWith('"""') || token.startsWith("'''")) return '""';
    return token;
  });
  return broken || depth !== 0 ? null : flat.split('\n');
}

function dottedName(text) {
  return text.split('.').map(part => part.trim().replace(/^(["'])(.*)\1$/, '$2')).join('.');
}

function hasWindowsSandbox(content) {
  const lines = statements(String(content || '').replace(/^\uFEFF/, ''));
  if (!lines) return false;

  const values = new Map();
  let table = '';
  for (const line of lines) {
    const header = /^\s*(\[{1,2})([^[\]]+)\]{1,2}\s*$/.exec(line);
    if (header) {
      // An array of tables is never one of the tables asked about.
      table = header[1] === '[' ? `${dottedName(header[2])}.` : '[[]].';
      continue;
    }
    const pair = /^\s*([\w\-."' \t]+?)\s*=\s*(.*?)\s*$/.exec(line);
    if (pair) values.set(table + dottedName(pair[1]), pair[2]);
  }

  const mode = values.get('windows.sandbox');
  if (mode !== undefined) return /^(["'])(elevated|unelevated)\1$/.test(mode);
  return LEGACY_FEATURES.some(name => values.get(`features.${name}`) === 'true');
}

module.exports = { hasWindowsSandbox };
