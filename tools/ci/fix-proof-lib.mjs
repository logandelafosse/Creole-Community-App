// What fix-proof.mjs decides, without running anything.
import { isTestPath } from '../../.agents/scripts/lib/repo.mjs';

/**
 * undefined for a file that isn't part of a test; else { run }, the runner of a test file, or {} for
 * what tests lean on (helpers, sample data, Jest's setup), which stays new beside the old code.
 */
export function testKind(file) {
  if (/^supabase\/tests\/.*\.test\.sql$/.test(file)) return { run: 'database' };
  if (/^supabase\/functions\/.*_test\.ts$/.test(file)) return { run: 'functions' };
  if (/\.test\.(tsx?|jsx?|mjs)$/.test(file)) return { run: 'jest' };
  const support =
    /^scripts\/db\/[\w-]+-shim\.sql$|^tools\/(jest|lint-fixtures)\/|(^|\/)fixtures\/|(^|\/)jest\.(config|setup)\.js$/;
  return isTestPath(file) || support.test(file) ? {} : undefined;
}

/** The reason after "No failing test:" in a description, unless it is empty or in a comment. */
export function withoutTest(body) {
  const text = (body ?? '').replace(/<!--[^]*?-->/g, '');
  const reason =
    /^[\s>*_-]*no failing test[*_]*:[*_]*[^\S\r\n]*(.*)$/im.exec(text)?.[1].trim() ?? '';
  return reason.split(/\s+/).filter((word) => /\p{L}/u.test(word)).length >= 3 ? reason : undefined;
}

const firstLine = (text) =>
  (text ?? '')
    // eslint-disable-next-line no-control-regex
    .replace(/\u001b\[[\d;]*m/g, '')
    .split('\n')
    .map((line) => line.trim())
    .find(Boolean) ?? '';

/** Each result: { file, name, state, why }. A file that never got to its tests has no name. */
export function readJest(suites, dir) {
  return suites.flatMap(({ file: full, message, tests }) => {
    const file = full.replace(`${dir}/`, '');
    if (!tests.length) return [{ file, state: 'stopped', why: firstLine(message) }];
    return tests.map(({ fullName, status, failureMessages = [] }) => ({
      file,
      name: fullName,
      state: status,
      why: firstLine(failureMessages[0]),
    }));
  });
}

/** pgTAP's output, or Deno's with --reporter=tap. */
export function readTap(output, file) {
  const results = [];
  const lines = output.split('\n').map((line) => line.trim());
  for (const line of lines) {
    const [, not, number, name] = /^(not )?ok (\d+)\s*-?\s*(.*)$/.exec(line) ?? [];
    if (!number || /#\s*(skip|todo)\b/i.test(name)) continue;
    results.push({ file, name: name || `test ${number}`, state: not ? 'failed' : 'passed' });
  }
  // SQL that the old database refuses ends the file: the tests after it never ran.
  const error = lines.find((line) => /\bERROR:|^error:/i.test(line));
  if (error || !results.length) {
    results.push({ file, state: 'stopped', why: error?.replace(/^psql:/, '') ?? 'no result' });
  }
  return results;
}

export const HOW =
  'Add a test that fails without the fix. If no cheap test can show the problem, add a line ' +
  '"No failing test: <why>" to the description.';

const LISTED = 20;

/** Which tests fail on the old code and pass on the new, and what to tell the author. */
export function proofFrom({ old, now }) {
  const key = ({ file, name }) => `${file}\0${name}`;
  const passes = new Set(now.filter((r) => r.state === 'passed').map(key));
  const shown = old.filter((r) => r.name && r.state === 'failed' && passes.has(key(r)));
  if (shown.length) {
    return {
      ok: true,
      lines: [
        `These changed tests fail on the old code and pass on the new (${shown.length}):`,
        ...shown.slice(0, LISTED).map((r) => `- ${r.file}: ${r.name}${r.why ? ` (${r.why})` : ''}`),
        ...(shown.length > LISTED ? [`- and ${shown.length - LISTED} more`] : []),
      ],
    };
  }
  const broken = now.filter((r) => r.state !== 'passed' && r.state !== 'pending');
  if (broken.length) {
    return {
      ok: false,
      lines: [
        "The changed tests don't pass on the new code here, so they show nothing yet:",
        ...broken.slice(0, LISTED).map((r) => `- ${r.file}: ${r.name ?? r.why}`),
      ],
    };
  }
  // A test that can't start shows that something is new, not that something was wrong.
  const stopped = old.filter((r) => r.state === 'stopped');
  return {
    ok: false,
    lines: [
      stopped.length
        ? 'No changed test fails on the old code. These never ran there:'
        : 'Every changed test passes on the old code too, so none of them shows the problem.',
      ...stopped.slice(0, LISTED).map((r) => `- ${r.file}: ${r.why}`),
      HOW,
    ],
  };
}
