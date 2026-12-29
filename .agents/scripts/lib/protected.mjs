// Files only the owner decides about. The edit guard (hook-guard-paths.mjs) refuses an agent's
// change to them, and a pull request that changes one waits for his approval (owner-review.mjs).

/**
 * Monitoring, and tools that only touch a copy made for the run. No merge needs them and no hosted
 * project hears from them, so a second agent's review is enough (the owner, 2026-12-28), as long as
 * `staysSmall` holds. A new workflow is not one of these until he adds it here.
 */
const SMALL_WORKFLOWS = /^\.github\/workflows\/(random-failures|smoke|local-stack)\.yml$/;

/**
 * Whether such a workflow can still only read the repo, open issues and send errors to Sentry.
 * `text` is null when the file is gone. Comments count too: GitHub fills in `${{ }}` in some of them.
 */
function staysSmall(text) {
  if (text === null) return true;
  const rights = /^permissions:\n(?: {2}[a-z-]+: (?:read|none)\n)+(?=\S|\n)/m;
  const more = [
    /(?<!\bissues): *['"]?write/i,
    /\bsecrets\b(?!\.SENTRY_DSN\b)/i,
    /\benvironment['"]?\s*:/i,
    /pull_request_target|workflow_run|workflow_call|self-hosted/i,
  ];
  return text !== undefined && rights.test(text) && !more.some((re) => re.test(text));
}

export const OWNER_FILES = [
  {
    test: (rel) => /^\.github\/workflows(\/|$)/.test(rel) && !SMALL_WORKFLOWS.test(rel),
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
  if (SMALL_WORKFLOWS.test(file.path) && !staysSmall(file.workflow)) {
    return 'This workflow could do more than watch or try things out.';
  }
  if (file.ciCommands) return 'It changes a command that CI runs.';
  return undefined;
}
