// The files a shell call plainly writes, moves or removes: redirects, tee, sed -i, cp, mv, rm and
// the like. The PR gates check the files a branch changed.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { simpleCommands } from './shell.mjs';

const isDir = (file) => fs.statSync(file, { throwIfNoEntry: false })?.isDirectory() ?? false;

/** The operands of a command: its words without options and redirects. */
function operands(words) {
  const found = [];
  for (let i = 1; i < words.length; i += 1) {
    if (/^\d$/.test(words[i].text) && words[i + 1]?.redirect) continue; // The 2 of 2>/dev/null.
    if (words[i].redirect) i += 1;
    else if (!words[i].text.startsWith('-')) found.push(words[i].text);
  }
  return found;
}

/** What `cp a b dir` writes: `b`, or `dir/a` and so on when the last operand is a folder. */
function copied(all, resolve) {
  const to = all.at(-1);
  if (all.length < 2) return [];
  return isDir(resolve(to)) ? all.slice(0, -1).map((f) => path.join(to, path.basename(f))) : [to];
}

// The option that carries a sed or perl script, with the script attached or as the next word.
const SCRIPT = {
  sed: /^(?:-[nrEsuz]*[ef]|--expression|--file)(=?.*)$/s,
  perl: /^-[aclnpswW0-7]*[eE](.*)$/s,
};

/** The files sed or perl is given: its operands without the script. */
function scripted(name, words) {
  const kept = [];
  let given = false;
  for (let i = 0; i < words.length; i += 1) {
    const script = i > 0 && SCRIPT[name].exec(words[i].text);
    if (!script) kept.push(words[i]);
    else {
      given = true;
      if (!script[1]) i += 1;
    }
  }
  // `sed -i '' ...` passes an empty suffix on macOS.
  const files = operands(kept).filter(Boolean);
  return given ? files : files.slice(1);
}

const inPlace = (words) => words.some((w) => /^(-\w*i|--in-place)/.test(w.text));

/** The files one command changes, as written in it. */
function targets(words, resolve) {
  const files = [];
  words.forEach(({ text, redirect }, i) => {
    const next = words[i + 1];
    if (redirect && text === '>' && next && !next.redirect) files.push(next.text);
  });
  const rest = operands(words);
  switch (path.basename(words[0].text)) {
    case 'git':
      if (rest[0] === 'rm') files.push(...rest.slice(1));
      if (rest[0] === 'mv') files.push(...rest.slice(1), ...copied(rest.slice(1), resolve));
      break;
    case 'rm':
    case 'tee':
    case 'touch':
    case 'truncate':
      files.push(...rest);
      break;
    case 'mv':
      files.push(...rest, ...copied(rest, resolve));
      break;
    case 'cp':
    case 'install':
    case 'ln':
    case 'rsync':
      files.push(...copied(rest, resolve));
      break;
    case 'sed':
    case 'perl':
      if (inPlace(words)) files.push(...scripted(path.basename(words[0].text), words));
      break;
    case 'dd':
      files.push(...rest.filter((w) => w.startsWith('of=')).map((w) => w.slice(3)));
      break;
  }
  return files;
}

/** Drops what may stand before a command: `sudo`, `env` and `NAME=value`. */
function bare(words) {
  const at = words.findIndex((w) => !/^(sudo|env|command|\w+=.*)$/s.test(w.text));
  return at === -1 ? [] : words.slice(at);
}

/** The folder a variable names: its value here, the temporary folder, or else the root of the repo. */
function folderOf(name, root) {
  return process.env[name] || (/^(TMPDIR|TMP|TEMP)$/.test(name) ? os.tmpdir() : root);
}

/**
 * The absolute paths a Bash call writes, from the folder it starts in. A variable may stand at the
 * start of a path (`$CLAUDE_PROJECT_DIR/...`, `$TMPDIR/...`).
 */
export function shellWrites(command, cwd, root) {
  const files = [];
  const dirs = new Map([[0, cwd]]); // A cd inside ( ... ) ends with it.
  for (const { words: all, shells } of simpleCommands(command) ?? []) {
    const words = bare(all);
    if (!words.length) continue;
    const dir = dirs.get(shells.findLast((shell) => dirs.has(shell)));
    const resolve = (file) => {
      const variable = /^\$(?:(\w+)|\{(\w+)\})\//.exec(file);
      return variable
        ? path.resolve(folderOf(variable[1] ?? variable[2], root), file.slice(variable[0].length))
        : path.resolve(dir, file);
    };
    if (words[0].text === 'cd' && words[1]) dirs.set(shells.at(-1), resolve(words[1].text));
    else files.push(...targets(words, resolve).map(resolve));
  }
  return files;
}
