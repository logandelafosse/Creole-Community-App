// Reads the simple commands in a Bash call, enough to find the one that opens a pull request and
// the text it sends. Anything a shell would have to run to know is marked, never guessed.

const HEREDOC = /^<<-?\s*(['"]?)(\w+)\1/;
const KEYWORDS = new Set(['then', 'do', 'else', 'elif', 'if', 'while', 'until', 'time', '!', '{']);

/** The lines after `from` up to the one that is only `word`, and where the text goes on. */
function heredocAt(text, from, word) {
  const lines = text.slice(from).split('\n');
  const end = lines.findIndex((line) => line.trim() === word);
  if (end === -1) return null;
  const body = lines.slice(0, end).join('\n');
  return { body, next: from + lines.slice(0, end + 1).join('\n').length };
}

/**
 * [{ words: [{ text, literal }], heredoc }] in order. A word is literal when it holds no variable
 * or command substitution, except "$(cat <<'EOF' ... EOF)", whose text is known. Returns null for a
 * call it can't follow (an open quote or heredoc).
 */
export function simpleCommands(text) {
  const commands = [];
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
    if (command.words.length) commands.push(command);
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
        const cat = /^\$\(\s*cat\s+(<<-?\s*(['"]?)(\w+)\2)[ \t]*\n/.exec(text.slice(i));
        if (cat) {
          const doc = heredocAt(text, i + cat[0].length, cat[3]);
          const close = doc && /^\s*\)/.exec(text.slice(doc.next));
          if (!close) return null;
          add(doc.body);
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
    } else if (c === '<' && HEREDOC.test(text.slice(i))) {
      endWord();
      const m = HEREDOC.exec(text.slice(i));
      pending.push({ command, word: m[2] });
      i += m[0].length;
    } else if (c === '#' && !word) {
      while (i < text.length && text[i] !== '\n') i += 1;
    } else if (c === '\n') {
      endCommand();
      i += 1;
      for (const { command: owner, word: end } of pending) {
        const doc = heredocAt(text, i, end);
        if (!doc) return null;
        owner.heredoc = doc.body;
        i = doc.next + 1;
      }
      pending = [];
    } else if (';&|()'.includes(c)) {
      endCommand();
      i += 1;
    } else if (/\s/.test(c)) {
      endWord();
      i += 1;
    } else if (c === '>' || c === '<') {
      endWord();
      add(c);
      endWord();
      i += 1;
    } else {
      add(c, c !== '$' && c !== '`');
      i += 1;
    }
  }
  endCommand();
  for (const { words } of commands) {
    while (words.length > 1 && (KEYWORDS.has(words[0].text) || /^\w+=/.test(words[0].text))) {
      words.shift();
    }
  }
  return commands;
}

/** The value of the first of these options (`--body x`, `--body=x`, `-b x`), as a word, or undefined. */
export function optionValue(words, ...names) {
  for (let i = 0; i < words.length; i += 1) {
    const { text, literal } = words[i];
    if (names.includes(text)) return words[i + 1];
    const name = names.find((n) => n.startsWith('--') && text.startsWith(`${n}=`));
    if (name) return { text: text.slice(name.length + 1), literal };
  }
  return undefined;
}
