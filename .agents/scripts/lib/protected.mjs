// Files only the owner decides about. The edit guard (hook-guard-paths.mjs) refuses an agent's
// change to them, and a pull request that changes one waits for his approval (owner-review.mjs).

/**
 * Monitoring, and tools that only touch a copy made for the run. No merge needs them and no hosted
 * project hears from them, so a second agent's review is enough (the owner, 2026-12-28), as long as
 * `staysSmall` holds. A new workflow is not one of these until he adds it here.
 */
const SMALL_WORKFLOWS = {
  '.github/workflows/random-failures.yml': { queue: 'random-failures', jobs: ['look'] },
  '.github/workflows/smoke.yml': { queue: 'smoke-${{ github.ref }}', jobs: ['smoke', 'report'] },
  '.github/workflows/local-stack.yml': {
    queue: 'local-stack-${{ github.ref }}',
    jobs: ['local-stack'],
  },
};

/**
 * Whether such a workflow still only reads the repo, opens issues and sends errors to Sentry, on
 * GitHub's own machines, under its own job names (a check is known by its job's name) and in its own
 * queue (one queue can stop another workflow's run). Only the parts named here may stand outside the
 * steps. `text` is null when the file is gone. `workflowProblem` in owner-review.mjs refuses YAML
 * that this could misread.
 */
function staysSmall(text, own) {
  if (text === null) return true;
  if (!text) return false;
  // GitHub fills in `${{ }}` in some comments too, so secrets are looked for in the whole text.
  const joined = text.replace(/\\\r?\n\s*/g, '');
  if (/\\[xu]/i.test(text) || /secrets(?!\.SENTRY_DSN\b)/i.test(joined)) return false;

  const lines = text
    .split(/\r?\n/)
    .map((line) => line.replace(/(^|\s)#.*$/, '').trimEnd())
    .filter(Boolean);
  // The events have to stand where the check below looks for them.
  if (!/^on:\n {2}\S/m.test(lines.join('\n'))) return false;
  let top;
  let part;
  return (
    ['permissions', 'concurrency', 'jobs'].every((key) => lines.includes(`${key}:`)) &&
    lines.every((line) => {
      const [, indent, key, value] = /^( *)([\w-]+): ?(.*)$/.exec(line) ?? [];
      if (/^\S/.test(line)) {
        top = key;
        return (
          /^(name|on|permissions|concurrency|env|jobs)$/.test(key ?? '') &&
          (key === 'name' || !value)
        );
      }
      if (top === 'on' && /^ {2}\S/.test(line)) {
        return /^(schedule|workflow_dispatch|pull_request)$/.test(key ?? '') && !value;
      }
      if (top === 'permissions') return /^(read|none)$/.test(value ?? '');
      if (top === 'concurrency') {
        return key === 'group' ? value === own.queue : key === 'cancel-in-progress';
      }
      if (top !== 'jobs') return true;
      if (/^ {0,3}\S/.test(line)) {
        return indent?.length === 2 && !value && own.jobs.includes(key);
      }
      if (/^ {4}\S/.test(line)) {
        part = key;
        if (key === 'runs-on') return value === 'ubuntu-latest';
        if (key === 'permissions') return !value;
        return /^(needs|if|timeout-minutes|env|steps)$/.test(key ?? '');
      }
      if (part === 'runs-on') return false;
      if (part !== 'permissions') return true;
      return /^(read|none)$/.test(value ?? '') || (key === 'issues' && value === 'write');
    })
  );
}

export const OWNER_FILES = [
  {
    test: (rel) => /^\.github\/workflows(\/|$)/.test(rel) && !Object.hasOwn(SMALL_WORKFLOWS, rel),
    why: 'Workflows need a person to change them.',
  },
  {
    test: (rel) => rel.startsWith('.github/PULL_REQUEST_TEMPLATE/'),
    why: "The owner's form for the changes he reviews is his to change.",
  },
  {
    test: (rel) => /^(\.github\/|docs\/)?CODEOWNERS$/.test(rel),
    why: 'The code owners file needs a person to change it.',
  },
  {
    test: (rel) => rel === 'supabase/invariant_exemptions.sql',
    why: 'The invariant exemption list is owner-reviewed.',
  },
  {
    test: (rel) =>
      /^\.agents\/scripts\/(lib\/|(pr-gates|owner-review|pre-merge|hook-guard-paths|hook-pr-description)\.mjs$)/.test(
        rel,
      ) || rel === '.claude/settings.json',
    why: 'The gates and the guards decide what may merge. The owner decides about them.',
  },
  {
    test: (rel) =>
      /^(scripts|tools\/db)\/check-[^/]+\.mjs$/.test(rel) ||
      /^(tools\/db\/access-rules\.mjs|scripts\/db\/test-local\.sh)$/.test(rel) ||
      /^\.gitleaks(\.toml|ignore)$/.test(rel) ||
      /(^|\/)\.npmrc$/.test(rel),
    why: 'CI checks need a person to change them.',
  },
  {
    test: (rel) => rel === '.agents/pstack.json',
    why: "pstack's version is the owner's call: its files tell agents what to do.",
  },
];

/** Why a changed file (changedLines in stack.mjs) needs the owner's yes, or undefined. */
export function ownerReason(file) {
  const names = [file.from, file.path].filter(Boolean);
  const rule = OWNER_FILES.find((o) => names.some((name) => o.test(name)));
  if (rule) return rule.why;
  if (file.existed && names[0].startsWith('supabase/migrations/')) {
    return 'Existing migrations are immutable. Add a new migration file instead.';
  }
  if (
    Object.hasOwn(SMALL_WORKFLOWS, file.path) &&
    !staysSmall(file.workflow, SMALL_WORKFLOWS[file.path])
  ) {
    return 'This workflow could do more than watch or try things out.';
  }
  if (file.ciCommands) return 'It changes a command that CI runs.';
  return undefined;
}
