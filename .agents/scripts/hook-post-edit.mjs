#!/usr/bin/env node
/**
 * Claude Code PostToolUse hook: lints the edited file and typechecks its workspace.
 * Exit 2 shows the errors to the agent so it fixes them before moving on.
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const LINTABLE = /\.(ts|tsx|js|mjs|cjs)$/;

function main() {
  const raw = fs.readFileSync(0, 'utf8');
  const payload = raw ? JSON.parse(raw) : {};
  const root = payload.cwd || process.cwd();
  const file = payload.tool_input?.file_path;
  if (!file || !LINTABLE.test(file) || !fs.existsSync(file)) return;

  const problems = [];
  const lint = spawnSync('npx', ['eslint', '--max-warnings=0', '--no-warn-ignored', file], {
    cwd: root,
    encoding: 'utf8',
  });
  if (lint.status !== 0) problems.push(lint.stdout || lint.stderr);

  // Typecheck the workspace that holds the file, if it has a tsconfig.
  const rel = path.relative(root, path.resolve(root, file)).split(path.sep);
  if (/\.tsx?$/.test(file) && (rel[0] === 'apps' || rel[0] === 'packages') && rel[1]) {
    const tsconfig = path.join(root, rel[0], rel[1], 'tsconfig.json');
    if (fs.existsSync(tsconfig)) {
      const tsc = spawnSync('npx', ['tsc', '--noEmit', '-p', tsconfig], {
        cwd: root,
        encoding: 'utf8',
      });
      if (tsc.status !== 0) problems.push(tsc.stdout || tsc.stderr);
    }
  }

  if (problems.length) {
    process.stderr.write(problems.join('\n'));
    process.exit(2);
  }
}

main();
