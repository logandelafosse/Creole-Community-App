const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const HOOK = path.resolve(__dirname, '../../.agents/scripts/hook-context-budget.mjs');

const reply = (tokens, extra = {}) =>
  JSON.stringify({
    type: 'assistant',
    isSidechain: false,
    message: { usage: { input_tokens: 5, cache_read_input_tokens: tokens - 5 } },
    ...extra,
  });

describe('context budget hook', () => {
  let dir;
  let lines;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'context-budget-test-'));
    lines = [];
  });

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  function run(payload = {}, env = {}) {
    const transcript = path.join(dir, 'transcript.jsonl');
    fs.writeFileSync(transcript, `${lines.join('\n')}\n`);
    const result = spawnSync(process.execPath, [HOOK], {
      input: JSON.stringify({
        session_id: 'test',
        transcript_path: transcript,
        hook_event_name: 'PostToolUse',
        ...payload,
      }),
      env: { ...process.env, TMPDIR: dir, ...env },
      encoding: 'utf8',
    });
    expect(result.status).toBe(0);
    return result.stdout ? JSON.parse(result.stdout).hookSpecificOutput : null;
  }

  it('says nothing under the budget', () => {
    lines.push(reply(199000));
    expect(run()).toBeNull();
  });

  it('tells the session once per level, and again after a compaction', () => {
    const told = [210000, 250000, 310000, 60000, 205000].map((tokens) => {
      lines.push(reply(tokens));
      return Boolean(run());
    });
    expect(told).toEqual([true, false, true, false, true]);
  });

  it('names the event and the size', () => {
    lines.push(reply(210000));
    const out = run();
    expect(out.hookEventName).toBe('PostToolUse');
    expect(out.additionalContext).toContain('210k tokens (budget 200k)');
  });

  it('ignores replies and calls that belong to a subagent', () => {
    lines.push(reply(100000), reply(900000, { isSidechain: true }));
    expect(run()).toBeNull();
    lines.push(reply(900000));
    expect(run({ agent_id: 'a1' })).toBeNull();
  });

  it('takes another budget from CONTEXT_BUDGET_TOKENS', () => {
    lines.push(reply(210000));
    expect(run({}, { CONTEXT_BUDGET_TOKENS: '400000' })).toBeNull();
  });

  it('stays silent when the transcript is missing or not JSON', () => {
    lines.push('not json "usage"');
    expect(run()).toBeNull();
    expect(run({ transcript_path: path.join(dir, 'none.jsonl') })).toBeNull();
  });
});
