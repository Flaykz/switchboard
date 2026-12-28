const path = require('path');
const fs = require('fs');

// --- Cross-platform shell resolution ---
const isWindows = process.platform === 'win32';

// Discover available shell profiles on this system.
// Returns an array of { id, name, path, args? } objects.
function discoverShellProfiles() {
  const profiles = [];

  if (isWindows) {
    const { execSync } = require('child_process');

    // CMD
    const comspec = process.env.COMSPEC || 'C:\\WINDOWS\\system32\\cmd.exe';
    if (fs.existsSync(comspec)) {
      profiles.push({ id: 'cmd', name: 'Command Prompt', path: comspec });
    }

    // PowerShell 7+ (pwsh)
    const pwshCandidates = [
      path.join(process.env.ProgramFiles || 'C:\\Program Files', 'PowerShell', '7', 'pwsh.exe'),
      path.join(process.env.ProgramFiles || 'C:\\Program Files', 'PowerShell', '7-preview', 'pwsh.exe'),
    ];
    for (const p of pwshCandidates) {
      if (fs.existsSync(p)) {
        profiles.push({ id: 'pwsh', name: 'PowerShell 7', path: p });
        break;
      }
    }

    // Windows PowerShell 5.x
    const ps5 = path.join(process.env.SystemRoot || 'C:\\WINDOWS', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    if (fs.existsSync(ps5)) {
      profiles.push({ id: 'powershell', name: 'Windows PowerShell', path: ps5 });
    }

    // Git Bash
    const gitBashCandidates = [
      path.join(process.env.ProgramFiles || 'C:\\Program Files', 'Git', 'bin', 'bash.exe'),
      path.join(process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', 'Git', 'bin', 'bash.exe'),
      path.join(process.env.LOCALAPPDATA || '', 'Programs', 'Git', 'bin', 'bash.exe'),
    ];
    for (const p of gitBashCandidates) {
      if (p && fs.existsSync(p)) {
        profiles.push({ id: 'git-bash', name: 'Git Bash', path: p });
        break;
      }
    }

    // MSYS2
    if (fs.existsSync('C:\\msys64\\usr\\bin\\bash.exe')) {
      profiles.push({ id: 'msys2', name: 'MSYS2', path: 'C:\\msys64\\usr\\bin\\bash.exe' });
    }

    // WSL distributions
    try {
      const raw = execSync('wsl.exe --list --quiet', { timeout: 5000, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] });
      const distros = raw.replace(/\0/g, '').split(/\r?\n/).map(s => s.trim()).filter(Boolean);
      for (const distro of distros) {
        profiles.push({ id: 'wsl:' + distro, name: 'WSL — ' + distro, path: 'wsl.exe', args: ['-d', distro] });
      }
    } catch {}
  } else {
    // macOS / Linux: read /etc/shells for the canonical list
    const seen = new Set();
    const shellNames = {
      'zsh': 'Zsh', 'bash': 'Bash', 'sh': 'POSIX Shell',
      'fish': 'Fish', 'nu': 'Nushell', 'pwsh': 'PowerShell',
      'dash': 'Dash', 'ksh': 'Korn Shell', 'tcsh': 'tcsh', 'csh': 'C Shell',
    };
    try {
      const lines = fs.readFileSync('/etc/shells', 'utf8').split('\n')
        .map(l => l.trim())
        .filter(l => l && !l.startsWith('#'));
      for (const shellPath of lines) {
        if (!fs.existsSync(shellPath)) continue;
        const base = path.basename(shellPath);
        // Deduplicate by basename (e.g. /bin/bash and /usr/bin/bash)
        if (seen.has(base)) continue;
        seen.add(base);
        const name = shellNames[base] || base;
        profiles.push({ id: base, name, path: shellPath });
      }
    } catch {
      // Fallback if /etc/shells is unreadable
      for (const [id, name, p] of [
        ['zsh', 'Zsh', '/bin/zsh'],
        ['bash', 'Bash', '/bin/bash'],
        ['sh', 'POSIX Shell', '/bin/sh'],
      ]) {
        if (fs.existsSync(p)) {
          profiles.push({ id, name, path: p });
        }
      }
    }
  }

  return profiles;
}

// Cache profiles (discovered once on startup, refreshed via IPC if needed)
let _shellProfiles = null;
function getShellProfiles() {
  if (!_shellProfiles) _shellProfiles = discoverShellProfiles();
  return _shellProfiles;
}

function resolveShell(profileId) {
  // If a profile is selected, use it
  if (profileId && profileId !== 'auto') {
    const profiles = getShellProfiles();
    const profile = profiles.find(p => p.id === profileId);
    if (profile && (profile.path === 'wsl.exe' || fs.existsSync(profile.path))) {
      return profile;
    }
  }

  // Auto: original detection logic
  // 1. Respect explicit SHELL env (set by Git Bash, MSYS2, WSL, etc.)
  if (process.env.SHELL && fs.existsSync(process.env.SHELL)) {
    return { id: 'auto', name: 'Auto', path: process.env.SHELL };
  }

  if (isWindows) {
    // 2. Look for Git Bash in common locations
    const candidates = [
      path.join(process.env.ProgramFiles || 'C:\\Program Files', 'Git', 'bin', 'bash.exe'),
      path.join(process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', 'Git', 'bin', 'bash.exe'),
      path.join(process.env.LOCALAPPDATA || '', 'Programs', 'Git', 'bin', 'bash.exe'),
      'C:\\msys64\\usr\\bin\\bash.exe',
    ];
    for (const c of candidates) {
      if (c && fs.existsSync(c)) return { id: 'auto', name: 'Auto', path: c };
    }
    // 3. Fall back to PowerShell / cmd
    return { id: 'auto', name: 'Auto', path: process.env.COMSPEC || 'powershell.exe' };
  }

  // Unix fallback chain
  for (const s of ['/bin/zsh', '/bin/bash', '/bin/sh']) {
    if (fs.existsSync(s)) return { id: 'auto', name: 'Auto', path: s };
  }
  return { id: 'auto', name: 'Auto', path: '/bin/sh' };
}

// Convert a Windows path to a WSL /mnt/ path
function windowsToWslPath(winPath) {
  if (!winPath) return winPath;
  // C:\Users\foo → /mnt/c/Users/foo
  const normalized = winPath.replace(/\\/g, '/');
  const match = normalized.match(/^([A-Za-z]):(\/.*)/);
  if (match) return '/mnt/' + match[1].toLowerCase() + match[2];
  return normalized;
}

function isWslShell(shellPath) {
  const base = path.basename(shellPath).toLowerCase();
  return base === 'wsl.exe' || base === 'wsl';
}

// What .NET's char.IsWhiteSpace accepts: JS \s lacks U+0085 and adds U+FEFF, and a
// difference would mispredict when PowerShell wraps an argument in quotes.
const DOTNET_WHITESPACE = /[\t-\r \u0085\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]/;

// Windows PowerShell 5.1 does not escape embedded double quotes when it builds a
// native command line, so `a" --flag "b` would reach the CLI as extra options.
// It wraps an argument in quotes only when some whitespace sits outside the
// argument's own quote pairs (backslashes are ignored in that count).
function windowsPowerShellWraps(s) {
  let quotes = 0;
  for (const c of s) {
    if (c === '"') quotes++;
    else if (quotes % 2 === 0 && DOTNET_WHITESPACE.test(c)) return true;
  }
  return false;
}

function escapeForWindowsPowerShell(s) {
  const wrapped = windowsPowerShellWraps(s);
  if (wrapped || !DOTNET_WHITESPACE.test(s)) {
    const escaped = s.replace(/(\\*)"/g, '$1$1\\"');
    return wrapped ? escaped.replace(/\\+$/, '$&$&') : escaped;
  }
  // All whitespace is already inside quotes: PowerShell will not wrap, and
  // escaping would expose it. Keep the quotes balanced; they are lost, not split.
  return (s.split('"').length % 2 ? s : s + '"').replace(/\\+(?=")/g, '$&$&');
}

// node-pty cuts the command line at a NUL: the closing quote after it would be lost,
// and the text before it would become shell syntax.
const withoutNul = value => (value == null ? '' : String(value).replace(/\0/g, ''));

// Shell-quote one argv token per shell family
function quoteArgForShell(shellPath, value) {
  const s = withoutNul(value);
  const base = path.basename(shellPath).toLowerCase();
  const isBashLike = base.includes('bash') || base.includes('zsh') || base === 'sh' || base === 'dash' || base === 'ksh' || isWslShell(shellPath);
  const isPowerShell = base.includes('powershell') || base.includes('pwsh');

  if (base === 'fish') {
    // fish: \\ and \' are escapes inside single quotes, unlike in POSIX shells
    return "'" + s.replace(/[\\']/g, '\\$&') + "'";
  }
  if (base === 'nu') {
    // Nushell: single quotes have no escape at all; double quotes do, and do not interpolate
    return '"' + s.replace(/[\\"]/g, '\\$&') + '"';
  }
  if (isBashLike) {
    // POSIX: wrap in single quotes, escape embedded single quotes as '\''
    return "'" + s.replace(/'/g, "'\\''") + "'";
  }
  if (isPowerShell) {
    // PowerShell: single-quoted string, escaped by doubling. The typographic
    // quotes U+2018-U+201B close such a string too.
    // Not safe on its own when the command resolves to a .cmd/.bat shim: PowerShell
    // hands the arguments to cmd.exe, which parses them again. The target is unknown
    // here; use cliCommand for text that is not under the user's control.
    const arg = base.includes('powershell') ? escapeForWindowsPowerShell(s) : s;
    return "'" + arg.replace(/['\u2018-\u201B]/g, '$&$&') + "'";
  }
  // cmd.exe: double-quote. A " is doubled so the text after it stays inside
  // quotes for cmd, for a .cmd shim and for a program that uses the C runtime's
  // parser; & | < > ^ are literal there. CommandLineToArgvW reads "" as the end
  // of the quotes, though, and may split the rest: see cliCommand.
  // Quotes do not protect %: follow each one with an empty expansion,
  // %cd:~,%, so that it can never open a variable name. A line break would end
  // the command, so it becomes a space.
  const escaped = s.replace(/\r\n?|\n/g, ' ')
    .replace(/(\\*)"/g, '$1$1""').replace(/\\+$/, '$&$&')
    .replace(/%/g, '%%cd:~,%');
  return '"' + escaped + '"';
}

function quoteArgvForShell(shellPath, argv) {
  return argv.map(a => quoteArgForShell(shellPath, a)).join(' ');
}

// A double quote cannot be written in a way that cmd.exe, a .cmd shim and both
// Windows argument parsers (C runtime, CommandLineToArgvW) all agree on, so where
// cmd.exe or CommandLineToArgvW may read the argument it becomes a single quote.
const withoutDoubleQuotes = s => s.replace(/"/g, "'");
const powerShellString = s => "'" + s.replace(/['\u2018-\u201B]/g, '$&$&') + "'";

// passes: how many times cmd.exe expands the %variables% of the argument.
// Known limit: a .cmd shim that reads %CMDCMDLINE% again (mise) sees the text before
// that expansion, so "100%" may arrive altered there. It cannot inject anything.
function quoteForCmd(value, passes = 1) {
  let quoted = quoteArgForShell('cmd.exe', withoutDoubleQuotes(value));
  for (let i = 1; i < passes; i++) quoted = quoted.replace(/%/g, '%%cd:~,%');
  return quoted;
}

// "cmd /c", "call", "start" and each side of a pipe read their command line again.
const rereads = text => (text.match(/(?<![\w.-])(?:cmd|call|start|comspec)(?![\w-])/gi) || []).length;
// Only the command that runs the CLI matters, not "call env.bat &&" before it.
const lastCmdCommand = prefix => (prefix.includes('^') ? prefix : /(?:"[^"]*"|[^&"])*$/.exec(prefix)[0]);
function cmdPasses(prefix, suffix) {
  const last = lastCmdCommand(prefix);
  const pipes = (last + ' ' + suffix).replace(/"[^"]*"|\|\|/g, '').split('|').length - 1;
  return 1 + rereads(last) + pipes;
}

// The only PowerShell prefixes whose target is known: environment variables set to a
// constant, then possibly a wrapper written with plain words and ending with "--"
// ("aws-vault exec profile --").
const PS_ENV = /^(?:\s*\$env:\w+\s*=\s*(?:'[^'\u2018-\u201B]*'|"[^"$`\u201C-\u201E]*"|\d+)\s*;)*/;
const PS_WRAPPER = /^\s*(?:([\w.\\/][\w.:\\/-]*\w)(?:\s+[\w.:\\/=@+-]+)*\s+--\s*)?$/;
function parsePowerShellPrefix(prefix) {
  const setup = PS_ENV.exec(prefix)[0];
  const rest = PS_WRAPPER.exec(prefix.slice(setup.length));
  return rest && { setup, wrapper: rest[1] || null, rest: rest[0].trim() };
}

// Windows PowerShell's form of $sbArgs[i] for an executable, copied only if it must be.
function windowsPowerShellArg(value, i) {
  // Windows PowerShell passes these unwrapped, quotes included, and "" inside
  // them would end the quotes for CommandLineToArgvW.
  const unwrapped = DOTNET_WHITESPACE.test(value) && !windowsPowerShellWraps(value);
  const escaped = escapeForWindowsPowerShell(unwrapped ? withoutDoubleQuotes(value) : value);
  if (escaped === value) return `$sbArgs[${i}]`;
  if (escaped === value.replace(/(\\*)"/g, '$1$1\\"')) return `($sbArgs[${i}] -replace '(\\\\*)"','$1$1\\"')`;
  return powerShellString(escaped);
}

function powerShellCommand(isPwsh, binary, values, prefix, suffix) {
  const join = parts => parts.filter(Boolean).join(' ');
  const parsed = parsePowerShellPrefix(prefix);
  const legacy = "$PSNativeCommandArgumentPassing = 'Legacy'";

  if (!parsed) {
    // Anything may run, a .cmd shim included. The first argument sets Legacy, so that
    // it comes after whatever the prefix does.
    const passes = Math.max(1, rereads(prefix));
    const [first, ...others] = values.map(v => powerShellString(quoteForCmd(v, passes)));
    return join([prefix, binary, `$(${legacy}; ${first})`, ...others, suffix]);
  }

  const { setup, wrapper, rest } = parsed;
  // A wrapper starts the CLI itself, and does not see PowerShell's aliases and scripts.
  // A wrapper that is a script may do anything with the arguments.
  const targets = wrapper
    ? [`${powerShellString(wrapper)}`, `${powerShellString(binary)} -CommandType Application`]
    : [powerShellString(binary)];
  // The arguments are written once, then rewritten for the target that is found. Only
  // an executable or a .ps1 gets them exact: a function or a .cmd may go through
  // cmd.exe, and gets the form of quoteForCmd (the -replace chain below).
  // Legacy passing keeps those quotes as they are; 'Standard' would escape them as \".
  // The line breaks matter: suffix may end with a # comment.
  const lines = [
    setup.trim(),
    'Set-StrictMode -Off',
    `$sbArgs = @(${values.map(powerShellString).join(',')})`,
    '$sbKnown = 0',
    `foreach ($sbCli in ${targets.map(t => `(Get-Command ${t} -ErrorAction Ignore | Select-Object -First 1)`).join(',')}) {`,
    'while ($sbCli.ResolvedCommand) { $sbCli = $sbCli.ResolvedCommand }',
    `if ('Application','ExternalScript' -contains $sbCli.CommandType -and $sbCli.Path -match '(?<![\\\\/]cmd)\\.(exe|com${wrapper ? '' : '|ps1'})$') { $sbKnown++ }`,
    '}',
    `if ($sbKnown -ne ${targets.length}) {`,
    legacy,
    `$sbArgs = @($sbArgs | ForEach-Object { '"' + ($_ -replace '"',"'" -replace '\\r\\n?|\\n',' ' -replace '\\\\+$','$0$0' -replace '%','%%cd:~,%') + '"' })`,
  ];
  if (!isPwsh) {
    lines.push('} else {', `$sbArgs = @(${values.map(windowsPowerShellArg).join(',')})`);
  } else {
    // PowerShell 7.0 to 7.2, or a profile that asks for it: embedded quotes are not escaped.
    lines.push(
      "} elseif (-not $PSNativeCommandArgumentPassing -or $PSNativeCommandArgumentPassing -eq 'Legacy') {",
      `$sbArgs = @($sbArgs -replace '"',"'")`,
    );
  }
  lines.push('}', join([rest, binary, '@sbArgs', suffix]));
  return lines.filter(Boolean).join('\n');
}

/**
 * Command line that runs a CLI with argv, for shellArgs. No value of argv can become
 * a command or a second argument, even one that holds arbitrary text (a prompt).
 * prefix and suffix are raw shell, written by the user.
 *
 * PowerShell passes arguments differently to an executable and to a .cmd/.bat shim
 * (cmd.exe parses those again), and only the running shell knows which one a name
 * resolves to: the command finds out itself. When in doubt it uses the cmd.exe form,
 * which is safe everywhere but alters " and % for an executable.
 */
function cliCommand(shellPath, binary, argv, { prefix = '', suffix = '', platform = process.platform } = {}) {
  const base = path.basename(shellPath).toLowerCase();
  const values = argv.map(withoutNul);
  const before = withoutNul(prefix);
  const after = withoutNul(suffix);
  const line = args => [before, binary, ...args, after].filter(Boolean).join(' ');

  if (base === 'cmd.exe' || base === 'cmd') {
    const passes = cmdPasses(before, after);
    return line(values.map(v => quoteForCmd(v, passes)));
  }
  const isPwsh = base.includes('pwsh');
  if (platform === 'win32' && values.length && (isPwsh || base.includes('powershell'))) {
    return powerShellCommand(isPwsh, binary, values, before, after);
  }
  return line(values.map(v => quoteArgForShell(shellPath, v)));
}

// Why a pre-launch command cannot be used, or null. A quote it leaves open, or one that
// "cmd /c" strips, turns every quoted value after it inside out: a prompt could run.
function prefixError(shellPath, rawPrefix) {
  const prefix = withoutNul(rawPrefix);
  const base = path.basename(shellPath).toLowerCase();
  const isCmd = base === 'cmd.exe' || base === 'cmd';
  if (!isCmd && !base.includes('powershell') && !base.includes('pwsh')) return null;
  if ((prefix.match(/"/g) || []).length % 2) return 'The pre-launch command leaves a double quote open.';
  if (isCmd && /(?<![\w.-])(?:cmd|comspec)(?![\w-])[^]*?\/[ckr][^]*"/i.test(lastCmdCommand(prefix))) {
    return 'The pre-launch command must not use double quotes after "cmd /c".';
  }
  return null;
}

// Why a command cannot be started because of its length, or null. Past these limits
// Windows shells fail with an obscure message, or none.
function commandLengthError(shellPath, command, platform = process.platform) {
  const base = path.basename(shellPath).toLowerCase();
  if (platform !== 'win32' || isWslShell(shellPath)) return null;
  const isPowerShell = base.includes('powershell') || base.includes('pwsh');
  // CreateProcess takes 32767 characters, and node-pty escapes each " it is given.
  const length = isPowerShell ? command.replace(/(\\*)"/g, '$1$1\\"').length : command.length;
  const max = isPowerShell ? 32000 : 8000;
  if (length <= max) return null;
  return `The prompt is too long for ${path.basename(shellPath)}, which accepts about ${max} characters with the options. Remove ${length - max} characters, or put the prompt in a file.`;
}

// Returns node-pty spawn args appropriate for the resolved shell: an array, or for
// a cmd.exe command the raw command line as a string.
function shellArgs(shellPath, command, profileArgs) {
  const cmd = withoutNul(command);
  const extraArgs = (profileArgs || []).map(withoutNul);
  const base = path.basename(shellPath).toLowerCase();
  const isBashLike = base.includes('bash') || base.includes('zsh') || base === 'sh';
  const isFish = base === 'fish';
  const isNushell = base === 'nu';

  // WSL: pass command via --exec to the distribution shell
  // cwd is handled separately via --cd in the spawn call.
  // --exec, not --: the latter runs the line through the distribution's default
  // shell first, which would expand $(...) inside the quoted command.
  if (isWslShell(shellPath)) {
    if (cmd) return [...extraArgs, '--exec', 'bash', '-l', '-i', '-c', cmd];
    return [...extraArgs, '--', 'bash', '-l', '-i'];
  }

  if (cmd) {
    if (isBashLike) return ['-l', '-i', '-c', cmd];
    if (isFish) return ['-l', '-c', cmd];
    if (isNushell) return ['-l', '-c', cmd];
    if (base.includes('powershell') || base.includes('pwsh')) return ['-NoLogo', '-Command', cmd];
    // node-pty rewrites " as \" in an array, which cmd.exe does not understand; it
    // passes a string through as is. /s strips exactly the outer quotes, /e:on
    // keeps the %cd:~,% of quoteArgForShell working if extensions are off.
    if (base === 'cmd.exe' || base === 'cmd') return '/e:on /s /c "' + cmd + '"';
    return ['/C', cmd];
  }
  if (isBashLike) return ['-l', '-i'];
  if (isFish) return ['-l', '-i'];
  if (isNushell) return ['-l', '-i'];
  if (base.includes('powershell') || base.includes('pwsh')) return ['-NoLogo', '-NoExit'];
  return [];
}

module.exports = { discoverShellProfiles, getShellProfiles, resolveShell, isWindows, isWslShell, windowsToWslPath, shellArgs, quoteArgForShell, quoteArgvForShell, cliCommand, prefixError, commandLengthError };
