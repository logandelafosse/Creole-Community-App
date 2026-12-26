// Reads the simple commands in a Bash call, enough to find the one that opens a pull request and
// the text it sends. Anything a shell would have to run to know is marked, never guessed.

const HEREDOC = /^<<(-?)[ \t]*(?:'([^'\n]+)'|"([^"\n]+)"|(\\?)([\w.-]+))/;
const KEYWORDS = new Set(['then', 'do', 'else', 'elif', 'if', 'while', 'until', 'time', '!', '{']);

/** What `<<EOF` at the start of `text` opens: its closing line, and whether a shell expands it. */
function heredocStart(text) {
  const m = HEREDOC.exec(text);
  if (!m) return null;
  const [all, dash, single, double, backslash, plain] = m;
  const quoted = Boolean(single ?? double ?? backslash);
  return { length: all.length, end: single ?? double ?? plain, dash, quoted };
}

/** The lines from `from` up to the closing one, and where the text goes on. */
function heredocText(text, from, { end, dash, quoted }) {
  const lines = text.slice(from).split('\n');
  const last = lines.findIndex((line) => (dash ? line.replace(/^\t+/, '') : line) === end);
  if (last === -1) return null;
  const body = lines
    .slice(0, last)
    .map((line) => (dash ? line.replace(/^\t+/, '') : line))
    .join('\n');
  return {
    text: body,
    literal: quoted || !/(^|[^\\])[$`]/.test(body),
    next: from + lines.slice(0, last + 1).join('\n').length,
  };
}

/**
 * [{ words: [{ text, literal }], heredoc, shells }] in order. A word is literal when it holds no
 * variable or command substitution, except "$(cat <<'EOF' ... EOF)", whose text is known. A heredoc
 * is { text, literal } too, a word that is a redirect sign (not a quoted one) has redirect set, and
 * shells numbers the ( ... ) around the command, outermost first.
 * Returns null for a call it can't follow (an open quote or heredoc).
 */
export function simpleCommands(text) {
  const commands = [];
  let shells = [0];
  let opened = 0;
  let command = { words: [], heredoc: undefined };
  let word = null;
  let pending = []; // Heredocs opened on this line; their text starts on the next one.
  const add = (chars, literal = true) => {
    word ??= { text: '', literal: true };
    word.text += chars;
    word.literal &&= literal;
  };
  const endWord = () => {
    if (word) command.words.push(word);
    word = null;
  };
  const endCommand = () => {
    endWord();
    if (command.words.length) commands.push(Object.assign(command, { shells }));
    command = { words: [], heredoc: undefined };
  };

  let i = 0;
  while (i < text.length) {
    const c = text[i];
    if (c === '\\') {
      if (text[i + 1] !== '\n') add(text[i + 1] ?? '');
      i += 2;
    } else if (c === "'") {
      const end = text.indexOf("'", i + 1);
      if (end === -1) return null;
      add(text.slice(i + 1, end));
      i = end + 1;
    } else if (c === '"') {
      add('');
      i += 1;
      while (text[i] !== '"') {
        if (i >= text.length) return null;
        const cat = /^\$\(\s*cat\s+(?=<<)/.exec(text.slice(i));
        const start = cat && heredocStart(text.slice(i + cat[0].length));
        const rest = start && /^[ \t]*\n/.exec(text.slice(i + cat[0].length + start.length));
        if (rest) {
          const doc = heredocText(text, i + cat[0].length + start.length + rest[0].length, start);
          const close = doc && /^\s*\)/.exec(text.slice(doc.next));
          if (!close) return null;
          add(doc.text, doc.literal);
          i = doc.next + close[0].length;
        } else if (text[i] === '\\' && /["\\$`\n]/.test(text[i + 1] ?? '')) {
          if (text[i + 1] !== '\n') add(text[i + 1]);
          i += 2;
        } else {
          add(text[i], text[i] !== '$' && text[i] !== '`');
          i += 1;
        }
      }
      i += 1;
    } else if (c === '<' && heredocStart(text.slice(i, i + 200))) {
      endWord();
      const start = heredocStart(text.slice(i, i + 200));
      pending.push({ command, start });
      i += start.length;
    } else if (/^\d?>&[\d-]/.test(text.slice(i, i + 4)) && !word) {
      i += /^\d?>&[\d-]/.exec(text.slice(i, i + 4))[0].length; // 2>&1 is not a command's end.
    } else if (c === '#' && !word) {
      while (i < text.length && text[i] !== '\n') i += 1;
    } else if (c === '\n') {
      endCommand();
      i += 1;
      for (const { command: owner, start } of pending) {
        const doc = heredocText(text, i, start);
        if (!doc) return null;
        owner.heredoc = doc;
        i = doc.next + 1;
      }
      pending = [];
    } else if (';&|()'.includes(c)) {
      endCommand();
      if (c === '(') shells = [...shells, (opened += 1)];
      if (c === ')' && shells.length > 1) shells = shells.slice(0, -1);
      i += 1;
    } else if (/\s/.test(c)) {
      endWord();
      i += 1;
    } else if (c === '>' || c === '<') {
      endWord();
      add(c);
      word.redirect = true;
      endWord();
      i += 1;
    } else {
      add(c, c !== '$' && c !== '`');
      i += 1;
    }
  }
  endCommand();
  for (const { words } of commands) {
    while (words.length > 1 && KEYWORDS.has(words[0].text)) words.shift();
  }
  return commands;
}

/** The value gh would use for an option (`--body x`, `--body=x`, `-b x`, `-bx`; the last one), as a word. */
export function optionValue(words, ...names) {
  let value;
  for (let i = 0; i < words.length; i += 1) {
    const { text, literal } = words[i];
    if (names.includes(text)) {
      i += 1;
      value = words[i];
      continue;
    }
    const name = names.find((n) => n.startsWith('--') && text.startsWith(`${n}=`));
    const short = names.find((n) => /^-\w$/.test(n) && text.startsWith(n));
    if (name) value = { text: text.slice(name.length + 1), literal };
    else if (short) value = { text: text.slice(2).replace(/^=/, ''), literal };
  }
  return value;
}
