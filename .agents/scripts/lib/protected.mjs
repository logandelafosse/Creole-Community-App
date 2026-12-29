// Files only the owner decides about. The edit guard (hook-guard-paths.mjs) refuses an agent's
// change to them, and a pull request that changes one waits for his approval (owner-review.mjs).

export const OWNER_FILES = [
  {
    test: (rel) => /^\.github\/workflows(\/|$)/.test(rel),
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
      /^\.agents\/scripts\/(lib\/|(pr-gates|owner-review|reviewed|pre-merge|hook-guard-paths|hook-pr-description)\.mjs$)/.test(
        rel,
      ) || rel === '.claude/settings.json',
    why: 'The gates and the guards decide what may merge. The owner decides about them.',
  },
  {
    test: (rel) =>
      /^(scripts|tools\/db)\/check-[^/]+\.mjs$/.test(rel) ||
      /^(tools\/db\/access-rules\.mjs|scripts\/db\/(test-local|up)\.sh)$/.test(rel) ||
      /^tools\/ci\/fix-proof[\w-]*\.m?js$/.test(rel) ||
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
  if (file.ciCommands) return 'It changes a command that CI runs.';
  return undefined;
}
