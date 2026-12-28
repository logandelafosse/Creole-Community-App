// What a repeated test run found: made by repeat.mjs, written up by report.mjs.
const path = require('node:path');

const ANSI = /\u001b\[[0-9;]*m/g;
const plain = (text) => String(text ?? '').replace(ANSI, '');

/** The failed tests of one `jest --json` report: [{ test, message }]. */
function jestFailures(report, root) {
  return report.testResults.flatMap((file) => {
    const name = path.relative(root, file.name);
    const tests = file.assertionResults.filter((t) => t.status === 'failed');
    if (file.status === 'failed' && tests.length === 0) {
      return [{ test: `${name}: the file did not run`, message: plain(file.message) }];
    }
    return tests.map((t) => ({
      test: `${name}: ${t.fullName}`,
      message: plain(t.failureMessages?.[0]),
    }));
  });
}

/** The failed pgTAP files in the output of `npm run db:test`: [{ test, message }]. */
function tapFailures(text) {
  const lines = plain(text).split('\n');
  const failures = [];
  let last;
  for (const line of lines) {
    const start = /^FAIL (supabase\/tests\/\S+)/.exec(line);
    if (start) {
      last = { test: start[1], message: '' };
      failures.push(last);
    } else if (/^ok {3}supabase\/tests\//.test(line)) last = undefined;
    else if (
      last &&
      /^(not ok|psql:.*(ERROR|FATAL|error):|DETAIL:| {2}- |#\s+(have|want):)/.test(line)
    )
      last.message += `${line}\n`;
  }
  return failures;
}

/** Each failed test once, with how many of the runs it failed in and its first message. */
function countFailures(runs) {
  const found = new Map();
  for (const failures of runs) {
    const seen = new Set();
    for (const { test, message } of failures) {
      if (seen.has(test)) continue;
      seen.add(test);
      const entry = found.get(test) ?? { test, count: 0, message };
      entry.count += 1;
      entry.message ||= message;
      found.set(test, entry);
    }
  }
  return [...found.values()].sort((a, b) => b.count - a.count || a.test.localeCompare(b.test));
}

const short = (message) => {
  const lines = plain(message)
    .split('\n')
    .filter((line) => line.trim())
    .slice(0, 6)
    .map((line) => line.slice(0, 200));
  // A fence longer than any in the text, so that a message can't end it.
  const fence = '`'.repeat(
    Math.max(
      3,
      ...(lines
        .join('\n')
        .match(/`+/g)
        ?.map((t) => t.length + 1) ?? []),
    ),
  );
  return lines.length ? [fence, ...lines, fence] : [];
};

const MOST = 20;

/** The issue's text, from the suites' results. A suite with none didn't finish. */
function reportText(results, runUrl) {
  const out = [];
  const section = (title, rows) => {
    if (!rows.length) return;
    out.push(`## ${title}`, '');
    // GitHub refuses an issue over 65,536 characters.
    for (const { test, count, times, message } of rows.slice(0, MOST)) {
      out.push(`- ${test.replace(/[`\r\n]/g, ' ')} (${count} of ${times} runs)`, '');
      out.push(...short(message).map((line) => `  ${line}`), '');
    }
    if (rows.length > MOST) out.push(`And ${rows.length - MOST} more, in the run's files.`, '');
  };
  const rows = results.flatMap(({ times, failed }) => failed.map((f) => ({ ...f, times })));
  section(
    'Fails only sometimes',
    rows.filter((r) => r.count < r.times),
  );
  section(
    'Fails every time',
    rows.filter((r) => r.count === r.times),
  );
  const missing = ['jest', 'db'].filter((s) => !results.some((r) => r.suite === s));
  if (missing.length)
    out.push(`No results from: ${missing.join(', ')}. That job stopped early.`, '');
  out.push(`The run: ${runUrl}`, '');
  out.push('How to find the cause: `docs/testing.md`, "Tests that fail at random".');
  return `${out.join('\n')}\n`;
}

module.exports = { jestFailures, tapFailures, countFailures, reportText };
