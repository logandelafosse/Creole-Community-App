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
  // What stands after each `<!--` counts only from its `-->`. One that never ends hides the rest.
  const [start, ...parts] = (body ?? '').split('<!--');
  const text = [start, ...parts.map((part) => part.split('-->').slice(1).join('-->'))].join('');
  const reason =
    /^[\s>*_-]*no failing test[*_]*:[*_]*[^\S\r\n]*(.*)$/im.exec(text)?.[1].trim() ?? '';
  return reason.split(/\s+/).filter((word) => /\p{L}/u.test(word)).length >= 3 ? reason : undefined;
}

const plain = (text) => (text ?? '').replace(/\u001b\[[\d;]*m/g, '');
const firstLine = (text) =>
  plain(text)
    .split('\n')
    .map((line) => line.trim())
    .find(Boolean) ?? '';

/**
 * Each result: { file, name, state, why }. A file that never got to its tests has no name, and is
 * `stopped`, or `hung` when it was still running at the time limit.
 */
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
  const lines = plain(output)
    .split('\n')
    .map((line) => line.trim());
  lines.forEach((line, i) => {
    const [, not, number, name] = /^(not )?ok (\d+)\s*-?\s*(.*)$/.exec(line) ?? [];
    if (!number || /#\s*(skip|todo)\b/i.test(name)) return;
    results.push({
      file,
      name: name || `test ${number}`,
      state: not ? 'failed' : 'passed',
      ...(not ? { why: tapReason(lines.slice(i + 1, i + 6)) } : {}),
    });
  });
  // SQL that the old database refuses ends the file: the tests after it never ran.
  const error = lines.find((line) => /\bERROR:|^error: (?!Test failed)/.test(line));
  if (error || !results.length) {
    results.push({ file, state: 'stopped', why: error?.replace(/^psql:/, '') ?? 'no result' });
  }
  return results;
}

/** What stands under a "not ok": pgTAP's "# have: 1", "# want: 2", or Deno's message. */
function tapReason([first = '', second = '', ...more]) {
  const message = /"message":"((?:[^"\\]|\\.)*)"/.exec(second)?.[1];
  if (message) return firstLine(JSON.parse(`"${message}"`));
  if (!first.startsWith('#')) return '';
  const rest = [second, ...more];
  const end = rest.findIndex((line) => !line.startsWith('#') || /^#\s*Failed test/.test(line));
  return rest
    .slice(0, end === -1 ? undefined : end)
    .map((line) => line.replace(/^#\s*/, ''))
    .join(', ');
}

export const HOW =
  'Add a test that fails without the fix. If no cheap test can show the problem, add a line ' +
  '"No failing test: <why>" to the description.';

const LISTED = 20;
const listed = ({ file, name, why }) =>
  `- ${file}: ${name ? `${name}${why ? ` (${why})` : ''}` : why}`;

/** Which tests fail on the old code and pass on the new, and what to tell the author. */
export function proofFrom({ old, now }) {
  const key = ({ file, name }) => `${file}\0${name}`;
  const passes = new Set(now.filter((r) => r.state === 'passed').map(key));
  const broken = now.filter((r) => ['failed', 'stopped', 'hung'].includes(r.state));
  // Two tests can have one name.
  for (const r of broken) passes.delete(key(r));
  const whole = (file) =>
    now.some((r) => r.file === file && r.state === 'passed') &&
    !broken.some((r) => r.file === file);
  const shown = old.filter(
    (r) =>
      (r.name && r.state === 'failed' && passes.has(key(r))) ||
      (r.state === 'hung' && whole(r.file)),
  );
  if (shown.length) {
    return {
      ok: true,
      shown,
      lines: [
        `These changed tests fail on the old code and pass on the new (${shown.length}):`,
        ...shown.slice(0, LISTED).map(listed),
        ...(shown.length > LISTED ? [`- and ${shown.length - LISTED} more`] : []),
      ],
    };
  }
  if (broken.length) {
    return {
      ok: false,
      lines: [
        "The changed tests don't pass on the new code here, so they show nothing yet:",
        ...broken.slice(0, LISTED).map(listed),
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
      ...stopped.slice(0, LISTED).map(listed),
      HOW,
    ],
  };
}
