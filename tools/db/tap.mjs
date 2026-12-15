// Reads the TAP output of one pgTAP file and says whether it passed.
// Fails on "not ok", on any "ERROR:" line, on a missing plan, and when the
// number of tests run differs from the plan.

export function checkTap(output) {
  const lines = output.split('\n');
  const problems = [];
  let planned = null;
  let ran = 0;
  for (const raw of lines) {
    const line = raw.trim();
    const plan = /^1\.\.(\d+)/.exec(line);
    if (plan) planned = Number(plan[1]);
    if (/^not ok\b/.test(line) && !/#\s*todo\b/i.test(line)) problems.push(line);
    if (/^(not )?ok\b/.test(line)) ran += 1;
    if (/\bERROR:/.test(line)) problems.push(line);
  }
  if (planned === null) problems.push('No plan line (1..N) found.');
  else if (planned !== ran) problems.push(`Planned ${planned} tests but ran ${ran}.`);
  return { ok: problems.length === 0, planned, ran, problems };
}
