// A first prompt is a positional argument, which a CLI reads as an option when it
// starts with a dash ("- fix this") and as a subcommand when it is a single word
// ("update"). A leading space keeps it a prompt. A NUL is removed first: the shell
// quoting drops it, which would uncover a dash behind it.
function positionalPrompt(prompt) {
  const text = String(prompt).replace(/\0/g, '');
  return /^-|^[\w-]+$/.test(text) ? ' ' + text : text;
}

module.exports = { positionalPrompt };
