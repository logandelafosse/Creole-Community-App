// Stacked branches: a PR built on another open PR's branch.
import { execFileSync } from 'node:child_process';

const run = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trim();
const ok = (...args) => {
  try {
    execFileSync('git', args, { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
};

/**
 * The branch this one is stacked on: the closest remote branch whose tip is in
 * HEAD's history and not yet in main. Falls back to `main`. `git` is injectable
 * for tests: { refs(), isAncestor(a, b), distance(a, b), sameCommit(a, b) }.
 */
export function stackBase({ main = 'origin/main', current = '', git = realGit() } = {}) {
  let best = main;
  let bestDistance = Infinity;
  for (const ref of git.refs()) {
    if (ref === main || ref === 'origin/HEAD' || ref === `origin/${current}`) continue;
    if (git.sameCommit(ref, 'HEAD')) continue;
    if (!git.isAncestor(ref, 'HEAD') || git.isAncestor(ref, main)) continue;
    const d = git.distance(ref, 'HEAD');
    if (d < bestDistance) {
      best = ref;
      bestDistance = d;
    }
  }
  return best;
}

export function realGit() {
  return {
    refs: () =>
      run('for-each-ref', '--format=%(refname:short)', 'refs/remotes/origin')
        .split('\n')
        .filter(Boolean),
    isAncestor: (a, b) => ok('merge-base', '--is-ancestor', a, b),
    distance: (a, b) => Number(run('rev-list', '--count', `${a}..${b}`)),
    sameCommit: (a, b) => run('rev-parse', a) === run('rev-parse', b),
  };
}

/** [{ path, added, deleted }] between a base and a branch, for the PR gates. */
export function changedLines(base, head = 'HEAD') {
  return run('diff', '--numstat', `${base}...${head}`)
    .split('\n')
    .filter(Boolean)
    .map((line) => {
      const [added, deleted, path] = line.split('\t');
      // Binary files show "-"; they do not count as lines.
      return { path, added: Number(added) || 0, deleted: Number(deleted) || 0 };
    });
}

export function isClean() {
  return run('status', '--porcelain') === '';
}

export { run as git };
