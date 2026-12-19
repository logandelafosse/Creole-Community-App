// The issue text for a failed nightly smoke run (K101): which flow failed, at
// which step, and the screenshots of the failure. The smoke workflow writes it
// to the run's summary on any failure, and on a failed night opens a `bug`
// issue with it, or comments on the open one.
//   node tools/smoke/report.js <test-output-dir> <run-url>
// Reads the JUnit report (report.xml) and Maestro's per-flow command logs
// (commands-*.json) from the folder; prints Markdown. No network.
const fs = require('node:fs');
const path = require('node:path');

const unescape = (s) =>
  s
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(Number(dec)))
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');

/** The failed test cases in a Maestro JUnit report: [{ flow, message }]. */
function parseJunit(xml) {
  const failed = [];
  for (const [, attrs, inner] of xml.matchAll(
    /<testcase\b([^>]*?)(?:\/>|>([\s\S]*?)<\/testcase>)/g,
  )) {
    const failure = /<(failure|error)\b([^>]*?)(?:\/>|>([\s\S]*?)<\/\1>)/.exec(inner ?? '');
    if (!failure) continue;
    const name = /\bname="([^"]*)"/.exec(attrs)?.[1] ?? 'unknown flow';
    const attrMessage = /\bmessage="([^"]*)"/.exec(failure[2])?.[1];
    const message = (failure[3] ?? attrMessage ?? '').trim();
    failed.push({ flow: unescape(name), message: unescape(message) });
  }
  return failed;
}

/** Every file under `dir`, as paths relative to it. */
function files(dir) {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const full = path.join(dir, e.name);
    return e.isDirectory()
      ? files(full).map((f) => path.join(e.name, f))
      : e.isFile()
        ? [e.name]
        : [];
  });
}

// Commands that run others (a sub-flow, a repeat, a retry). When one fails,
// the command inside it that failed is the step to name.
const COMPOSITE = /^(runFlow|repeat|retry)/;

/** How a command reads in the issue: its label, or its kind and target. */
function describe(command) {
  const [kind, body] = Object.entries(command ?? {})[0] ?? ['unknown command', null];
  if (body && typeof body === 'object') {
    if (typeof body.label === 'string' && body.label) return body.label;
    if (COMPOSITE.test(kind)) return `${kind} ${body.sourceDescription ?? ''}`.trim();
    const target = body.selector ?? body.element ?? body.condition ?? body;
    const text = JSON.stringify(target);
    return `${kind} ${text.length > 160 ? `${text.slice(0, 157)}...` : text}`;
  }
  return kind;
}

/**
 * The failed step of each flow, from Maestro's command logs
 * (commands-(flow).json, one entry per command with its status; a sub-flow's
 * commands have entries of their own). The innermost failed command: the
 * last failed one that runs no others, else the last failed one.
 */
function failedSteps(dir) {
  const steps = {};
  for (const file of files(dir)) {
    const match = /^commands-\(?(.+?)\)?\.json$/.exec(path.basename(file));
    if (!match) continue;
    let entries;
    try {
      entries = JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8'));
    } catch {
      continue;
    }
    if (!Array.isArray(entries)) continue;
    const failed = entries.filter((e) => e?.metadata?.status === 'FAILED');
    const kind = (e) => Object.keys(e.command ?? {})[0] ?? '';
    const inner = failed.filter((e) => !COMPOSITE.test(kind(e)));
    const last = inner[inner.length - 1] ?? failed[failed.length - 1];
    if (last) steps[match[1]] = describe(last.command);
  }
  return steps;
}

/** The screenshots Maestro took when a flow failed, by file name. */
function failureScreenshots(dir) {
  return files(dir).filter((f) => /\.png$/i.test(f) && /❌|fail/i.test(path.basename(f)));
}

function issueBody({ failures, steps, screenshots, runUrl, reportFound }) {
  const lines = ['The nightly device flows failed on the Android emulator.', ''];
  if (!reportFound) {
    lines.push(
      'No flow report was written: the build, the emulator or Maestro failed before the flows ran. See the run log.',
    );
  } else if (failures.length === 0) {
    lines.push('The report lists no failed flow; a step after the flows failed. See the run log.');
  } else {
    lines.push('| Flow | Failed step | Maestro said |', '| --- | --- | --- |');
    const cell = (s) => s.replace(/\|/g, '\\|').replace(/\s+/g, ' ').slice(0, 300);
    for (const f of failures) {
      const flow = f.flow.replace(/\.ya?ml$/, '');
      const step = steps[flow] ?? steps[f.flow] ?? 'see the run log';
      lines.push(`| ${cell(flow)} | ${cell(step)} | ${cell(f.message || 'no message')} |`);
    }
  }
  lines.push('');
  const kept = 'the `smoke-screenshots` artifact of the run below (kept 14 days)';
  if (screenshots.length) {
    lines.push(`Screenshots of the failure are in ${kept}:`);
    for (const s of screenshots) lines.push(`- \`${s}\``);
  } else {
    lines.push(`Screenshots of every step are in ${kept}.`);
  }
  lines.push('', `Run: ${runUrl}`);
  return lines.join('\n');
}

function report(dir, runUrl) {
  const junit = path.join(dir, 'report.xml');
  const reportFound = fs.existsSync(junit);
  return issueBody({
    failures: reportFound ? parseJunit(fs.readFileSync(junit, 'utf8')) : [],
    steps: failedSteps(dir),
    screenshots: failureScreenshots(dir),
    runUrl,
    reportFound,
  });
}

module.exports = { parseJunit, failedSteps, failureScreenshots, issueBody, report };

if (require.main === module) {
  const [dir = 'smoke-output', runUrl = ''] = process.argv.slice(2);
  process.stdout.write(`${report(dir, runUrl)}\n`);
}
