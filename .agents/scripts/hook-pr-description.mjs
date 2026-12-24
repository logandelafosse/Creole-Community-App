#!/usr/bin/env node
/**
 * Claude Code PreToolUse hook: runs the PR gates on a description before the PR opens, so CI does
 * not fail on it right after. Reads `gh pr create`, `gh api .../pulls` and a GitHub connector's
 * create_pull_request. Exit 2 refuses the call and shows what is missing. When it can't find the
 * description in the call, it lets the call through and CI decides.
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { runGates } from './lib/pr-rules.mjs';
import { changedLines, stackBase } from './lib/stack.mjs';

const VALUE = `("[^"]*"|'[^']*'|[^\\s"']+)`;
const unquote = (text) => text.replace(/^(["'])(.*)\1$/s, '$2');

function option(command, ...patterns) {
  for (const pattern of patterns) {
    const m = new RegExp(`(?:^|\\s)${pattern}${VALUE}`).exec(command);
    if (m) return unquote(m[1]);
  }
  return undefined;
}

/** { body, head, base, repo, dir } when the call opens a PR with a description it can read. */
export function pullRequestFrom({ tool_name: tool = '', tool_input: input = {}, cwd = '.' }) {
  if (/create_pull_request$/.test(tool)) {
    const { body = '', head, base, owner, repo } = input;
    return { body, head, base, repo: owner && repo && `${owner}/${repo}`, dir: cwd };
  }
  const command = tool === 'Bash' ? (input.command ?? '') : '';
  const api = /\bgh api\b[^\n|;&]*?\brepos\/([^/\s]+\/[^/\s"']+)\/pulls(?=["'\s])/.exec(command);
  const creates = api
    ? /(?:-X|--method)[ =]?POST\b|\stitle=|\sbody=/.test(command)
    : /\bgh pr create\b/.test(command) && !/\s--(?:web|fill\S*|help)\b/.test(command);
  if (!creates) return null;

  const cd = option(command, 'cd ');
  const dir = cd ? path.resolve(cwd, cd) : cwd;
  const file = api
    ? /\bbody=@("[^"]*"|'[^']*'|[^\s"']+)/.exec(command)?.[1]
    : option(command, '--body-file[= ]', '-F[= ]?');
  let body;
  if (file && fs.existsSync(path.resolve(dir, unquote(file)))) {
    body = fs.readFileSync(path.resolve(dir, unquote(file)), 'utf8');
  } else if (/^##\s/m.test(command)) {
    body = command; // Written in the same command: its lines are the description's lines.
  } else {
    return null;
  }
  return {
    body,
    dir,
    head: api ? option(command, '(?:-f|-F) ?head=') : option(command, '--head[= ]', '-H '),
    base: api ? option(command, '(?:-f|-F) ?base=') : option(command, '--base[= ]', '-B '),
    repo: api ? api[1] : option(command, '--repo[= ]', '-R '),
  };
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
  const base = pr.base ? `origin/${pr.base}` : stackBase({ current: branch });
  const known = git('for-each-ref', '--format=%(refname:short)', `refs/heads/${branch}`);
  const results = runGates({ body: pr.body, files: changedLines(base, known || 'HEAD'), branch });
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
