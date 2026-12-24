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
      env: { ...process.env, TMPDIR: dir, TEMP: dir, TMP: dir, CONTEXT_BUDGET_TOKENS: '', ...env },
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

  it('does not repeat itself when the size dips a little', () => {
    const told = [201000, 199500, 200500, 199000, 202000].map((tokens) => {
      lines.push(reply(tokens));
      return Boolean(run());
    });
    expect(told).toEqual([true, false, false, false, false]);
  });

  it('counts tokens written to the cache, and reads the end of a long transcript', () => {
    lines.push(reply(1000), JSON.stringify({ type: 'user', text: 'x'.repeat(1500000) }));
    const usage = { input_tokens: 5, cache_creation_input_tokens: 250000 };
    lines.push(JSON.stringify({ type: 'assistant', message: { usage } }));
    expect(run().additionalContext).toContain('250k tokens');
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
    expect(run({}, { CONTEXT_BUDGET_TOKENS: '300k' })).toBeNull();
    expect(run({}, { CONTEXT_BUDGET_TOKENS: 'lots' })).not.toBeNull();
  });

  it('tells again after a compaction with a small budget', () => {
    const told = [55000, 5000, 55000].map((tokens) => {
      lines.push(reply(tokens));
      return Boolean(run({}, { CONTEXT_BUDGET_TOKENS: '50k' }));
    });
    expect(told).toEqual([true, false, true]);
  });

  it('stays silent when the transcript is missing or not JSON', () => {
    lines.push('not json "usage"');
    expect(run()).toBeNull();
    expect(run({ transcript_path: path.join(dir, 'none.jsonl') })).toBeNull();
  });
});
