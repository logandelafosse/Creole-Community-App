// Whether main's own checks passed. Merging stops while they are red: ten pull requests once merged
// on top of a broken main, and nobody could tell whose fault the next failure was.

/**
 * What the newest runs of CI on main say, newest first as GitHub lists them: `red` is the run that
 * failed, when no later one passed; `running` are the merges whose checks aren't done, and `stopped`
 * the ones that somebody cancelled. A run started again keeps its first answer until it is done.
 */
export function mainChecks(runs) {
  const running = [];
  const stopped = [];
  for (const run of runs) {
    if (run.status !== 'completed') {
      if (run.run_attempt > 1) return { red: run, running, stopped };
      running.push(run);
    } else if (run.conclusion === 'success') return { running, stopped };
    else if (run.conclusion === 'cancelled') stopped.push(run);
    else return { red: run, running, stopped };
  }
  return { unknown: true, running, stopped };
}
