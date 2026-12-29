// Whether main's own checks passed. Merging stops while they are red: ten pull requests once merged
// on top of a broken main, and nobody could tell whose fault the next failure was.

/**
 * What the newest runs of CI on main say, newest first as GitHub lists them: `red` is the run that
 * didn't pass, when no later one did; `running` are the merges whose checks aren't done. A run that
 * was stopped, or ran out of time, shows nothing, so it is red too. So is one that somebody started
 * again, until it is done.
 */
export function mainChecks(runs) {
  const running = [];
  for (const run of runs) {
    if (run.status === 'completed' ? run.conclusion !== 'success' : run.run_attempt > 1) {
      return { red: run, running };
    }
    if (run.status === 'completed') return { running };
    running.push(run);
  }
  return { unknown: true, running };
}
