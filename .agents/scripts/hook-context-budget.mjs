#!/usr/bin/env node
/**
 * Claude Code hook (UserPromptSubmit, PostToolUse): tells the session when its context is large.
 *
 * Every call re-reads the whole context, so each step of a long session costs more than the last.
 * Past the budget (200,000 tokens, or CONTEXT_BUDGET_TOKENS) this adds one short note, and one
 * more for each further 100,000 tokens. It never blocks a tool.
 */
import { Buffer } from 'node:buffer';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export const DEFAULT_BUDGET = 200_000;
const STEP = 100_000;
const DIP = 50_000; // A smaller drop is not a compaction, so it doesn't bring a note back.
const TAIL_BYTES = 1024 * 1024;

/** Context tokens of the newest main-thread reply in a transcript's lines, or null. */
export function contextTokens(lines) {
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    if (!lines[i].includes('"usage"')) continue;
    let entry;
    try {
      entry = JSON.parse(lines[i]);
    } catch {
      continue; // The first line of the tail is usually cut.
    }
    const usage = entry.message?.usage;
    if (entry.type !== 'assistant' || entry.isSidechain || !usage) continue;
    const total =
      (usage.input_tokens ?? 0) +
      (usage.cache_read_input_tokens ?? 0) +
      (usage.cache_creation_input_tokens ?? 0);
    if (total > 0) return total;
  }
  return null;
}

/** The budget from CONTEXT_BUDGET_TOKENS: "300000" or "300k". Anything else means the default. */
export function budgetFrom(text = '') {
  const m = /^([1-9]\d*)(k?)$/i.exec(text.trim());
  return m ? Number(m[1]) * (m[2] ? 1000 : 1) : DEFAULT_BUDGET;
}

/** 0 under the budget, 1 from the budget, and one more for each further STEP. */
export function level(tokens, budget = DEFAULT_BUDGET) {
  return tokens < budget ? 0 : 1 + Math.floor((tokens - budget) / STEP);
}

export function note(tokens, budget = DEFAULT_BUDGET) {
  const k = (n) => `${Math.round(n / 1000)}k`;
  return (
    `This session's context is ${k(tokens)} tokens (budget ${k(budget)}), and every call re-reads it. ` +
    'Finish the step you are on, write down what is done, what is open and what was decided, ' +
    'then carry on in a fresh session or after /compact. Give new work to an agent with a short brief.'
  );
}

function tail(file) {
  const fd = fs.openSync(file, 'r');
  try {
    const { size } = fs.fstatSync(fd);
    const length = Math.min(size, TAIL_BYTES);
    const buffer = Buffer.alloc(length);
    fs.readSync(fd, buffer, 0, length, size - length);
    return buffer.toString('utf8').split('\n');
  } finally {
    fs.closeSync(fd);
  }
}

function main() {
  const payload = JSON.parse(fs.readFileSync(0, 'utf8') || '{}');
  // A subagent's hook calls carry the main session's transcript, so skip them.
  if (!payload.transcript_path || !payload.session_id || payload.agent_id) return;
  const tokens = contextTokens(tail(payload.transcript_path));
  if (tokens === null) return;
  const budget = budgetFrom(process.env.CONTEXT_BUDGET_TOKENS);
  const now = level(tokens, budget);

  // Remembers the level already told, until the context drops well below it (/compact).
  const id = String(payload.session_id).replace(/[^\w-]/g, '');
  const state = path.join(os.tmpdir(), `context-budget-${id}`);
  const told = fs.existsSync(state) ? Number(fs.readFileSync(state, 'utf8')) || 0 : 0;
  if (now > told || level(tokens + DIP, budget) < told) fs.writeFileSync(state, String(now));
  if (now <= told) return;

  const hookSpecificOutput = {
    hookEventName: payload.hook_event_name,
    additionalContext: note(tokens, budget),
  };
  process.stdout.write(JSON.stringify({ hookSpecificOutput }));
}

if (process.argv[1] && import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href) {
  try {
    main();
  } catch {
    // A reminder is never worth failing a tool call for.
  }
}
