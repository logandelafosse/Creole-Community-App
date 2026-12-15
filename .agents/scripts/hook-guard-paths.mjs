#!/usr/bin/env node
/**
 * Claude Code PreToolUse hook: refuses agent edits to protected paths.
 * Reads the hook payload from stdin. Exit 2 blocks the tool call and shows stderr to the agent.
 */
import fs from 'node:fs';
import path from 'node:path';

export const PROTECTED = [
  {
    test: (rel) => rel.startsWith('.github/workflows/'),
    why: 'Workflows need a person to change them.',
  },
  {
    test: (rel) => path.basename(rel) === 'database.types.ts',
    why: 'Generated file. Regenerate it with the project script.',
  },
  {
    test: (rel) => /invariant_exemptions/.test(rel),
    why: 'The invariant exemption list is owner-reviewed.',
  },
  {
    test: (rel, abs) => rel.startsWith('supabase/migrations/') && fs.existsSync(abs),
    why: 'Existing migrations are immutable. Add a new migration file instead.',
  },
];

export function check(payload, root = process.cwd()) {
  const input = payload.tool_input || {};
  const file = input.file_path || input.notebook_path;
  if (!file) return null;
  const abs = path.resolve(root, file);
  const rel = path.relative(root, abs).split(path.sep).join('/');
  const hit = PROTECTED.find((p) => p.test(rel, abs));
  return hit ? `Refused: ${rel} is protected. ${hit.why}` : null;
}

function main() {
  let raw = '';
  try {
    raw = fs.readFileSync(0, 'utf8');
  } catch {
    process.exit(0);
  }
  const payload = raw ? JSON.parse(raw) : {};
  const reason = check(payload, payload.cwd || process.cwd());
  if (reason) {
    process.stderr.write(`${reason}\n`);
    process.exit(2);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === new URL(import.meta.url).pathname) main();
