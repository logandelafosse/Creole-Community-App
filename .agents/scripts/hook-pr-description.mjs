#!/usr/bin/env node
/**
 * Claude Code PreToolUse hook: runs the PR gates on a description before the PR opens, so CI does
 * not fail on it right after. Reads `gh pr create`, `gh api .../pulls` and a GitHub connector's
 * create_pull_request. Exit 2 refuses the call and shows what is missing. When it can't tell what the
 * description will be, it lets the call through and CI decides.
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { runGates } from './lib/pr-rules.mjs';
import { optionValue, simpleCommands } from './lib/shell.mjs';
import { changedLines } from './lib/stack.mjs';

const PULLS = /^\/?repos\/([^/]+\/[^/]+)\/pulls$/;
const NOT_SENT = /^(--web|-w|--fill.*|-f|--help|-h|--dry-run|--template|-T|--recover)$/;

/** The gh call that opens a PR, as { body, bodyFile, head, base, repo } words, or null. */
function ghCreate(words) {
  const [gh, ...rest] = words;
  if (gh?.text !== 'gh') return null;
  const names = rest.map((w) => w.text);
  const verb = names.findIndex((n, i) => n === 'pr' && names[i + 1] === 'create');
  // Only -R can stand before the verb.
  if (verb === 0 || (verb === 2 && /^(-R|--repo)$/.test(names[0]))) {
    if (names.some((n) => NOT_SENT.test(n))) return null;
    return {
      body: optionValue(rest, '--body', '-b'),
      bodyFile: optionValue(rest, '--body-file', '-F'),
      head: optionValue(rest, '--head', '-H'),
      base: optionValue(rest, '--base', '-B'),
      repo: optionValue(rest, '--repo', '-R')?.text,
    };
  }
  if (names[0] !== 'api') return null;
  const endpoint = names.map((n) => PULLS.exec(n)).find(Boolean);
  if (!endpoint) return null;
  const fields = {};
  rest.forEach(({ text }, i) => {
    if (!/^(-f|-F|--field|--raw-field)$/.test(text) || !rest[i + 1]) return;
    const { text: pair, literal } = rest[i + 1];
    const [key] = pair.split('=', 1);
    fields[key] = { text: pair.slice(key.length + 1), literal, typed: /^(-F|--field)$/.test(text) };
  });
  const method = optionValue(rest, '-X', '--method')?.text;
  if (method ? method.toUpperCase() !== 'POST' : !fields.title && !fields.body) return null;
  const { body, head, base } = fields;
  const file = body?.typed && body.text.startsWith('@');
  return {
    body: file ? undefined : body,
    bodyFile: file ? { ...body, text: body.text.slice(1) } : undefined,
    head,
    base,
    repo: endpoint[1].startsWith('{') ? undefined : endpoint[1],
  };
}

/** A description file's text: from an earlier heredoc in the same call, else from disk. */
function fileText(file, dir, earlier) {
  const mentions = earlier.filter(({ words }) => words.some((w) => w.text.includes(file)));
  if (mentions.length === 0) {
    const full = path.resolve(dir, file);
    return fs.existsSync(full) ? fs.readFileSync(full, 'utf8') : undefined;
  }
  const { words, heredoc } = mentions.at(-1);
  const writes = words.map((w) => w.text).join(' ') === `cat > ${file}`;
  return mentions.length === 1 && writes ? heredoc : undefined;
}

/** { body, head, base, repo, dir } when the call opens a PR with a description it can read. */
export function pullRequestFrom({ tool_name: tool = '', tool_input: input = {}, cwd = '.' }) {
  if (/create_pull_request$/.test(tool)) {
    const { body = '', head, base, owner, repo } = input;
    return { body, head, base, repo: owner && repo && `${owner}/${repo}`, dir: cwd };
  }
  if (tool !== 'Bash' || !/\bgh\b/.test(input.command ?? '')) return null;
  const commands = simpleCommands(input.command) ?? [];
  let dir = cwd;
  for (const [i, { words }] of commands.entries()) {
    if (words[0].text === 'cd') {
      if (!words[1]?.literal) return null;
      dir = path.resolve(dir, words[1].text);
    }
    const pr = ghCreate(words);
    if (!pr) continue;
    const known = [pr.body, pr.bodyFile, pr.head, pr.base].every((w) => !w || w.literal);
    if (!known) return null;
    const body = pr.bodyFile
      ? fileText(pr.bodyFile.text, dir, commands.slice(0, i))
      : pr.body?.text;
    if (body === undefined) return null;
    return { body, head: pr.head?.text, base: pr.base?.text, repo: pr.repo, dir };
  }
  return null;
}

function repoName(dir) {
  const url = execFileSync('git', ['remote', 'get-url', 'origin'], { cwd: dir, encoding: 'utf8' });
  return url
    .trim()
    .replace(/\.git$/, '')
    .split(/[/:]/)
    .slice(-2)
    .join('/')
    .toLowerCase();
}

function main() {
  const payload = JSON.parse(fs.readFileSync(0, 'utf8') || '{}');
  const pr = pullRequestFrom(payload);
  if (!pr) return;
  const here = repoName(process.env.CLAUDE_PROJECT_DIR || process.cwd());
  if ((pr.repo ?? repoName(pr.dir)).toLowerCase() !== here) return;
  process.chdir(pr.dir);

  const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trim();
  const branch = (pr.head ?? git('branch', '--show-current')).replace(/^.*:/, '');
  const exists = (ref) => git('for-each-ref', '--format=%(refname)', ref) !== '';
  const head = pr.head
    ? [`refs/heads/${branch}`, `refs/remotes/origin/${branch}`].find(exists)
    : 'HEAD';
  if (!head) return; // A branch this clone doesn't have.
  // GitHub opens a PR against main unless told otherwise, also from a stacked branch.
  const files = changedLines(`origin/${pr.base ?? 'main'}`, head);
  const results = runGates({ body: pr.body, files, branch });
  const failed = results.filter(([, r]) => r.level === 'error');
  if (!failed.length) return;
  process.stderr.write(
    ['Refused: the PR gates would fail as soon as this PR opens. Fix the description first.']
      .concat(failed.map(([name, r]) => `- ${name}: ${r.message}`))
      .join('\n') + '\n',
  );
  process.exitCode = 2;
}

if (process.argv[1] && path.resolve(process.argv[1]) === new URL(import.meta.url).pathname) {
  try {
    main();
  } catch {
    // A call this can't read goes through; CI runs the same gates.
  }
}
