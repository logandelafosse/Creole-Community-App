// Whether main's own checks passed. Merging stops while they are red: ten pull requests once merged
// on top of a broken main, and nobody could tell whose fault the next failure was.

/**
 * What the newest runs of CI on main say, newest first as GitHub lists them: `red` is the run that
 * failed, when no later one passed; `running` are the merges whose checks aren't done.
 */
export function mainChecks(runs) {
  const running = [];
  for (const run of runs) {
    if (run.status !== 'completed') running.push(run);
    else if (run.conclusion === 'success') return { running };
    else if (run.conclusion !== 'cancelled') return { red: run, running };
  }
  return { unknown: true, running };
}
