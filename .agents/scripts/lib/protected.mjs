// Files only the owner decides about. The edit guard (hook-guard-paths.mjs) refuses an agent's
// change to them, and the PR gates ask for the owner's yes in the description.

export const OWNER_FILES = [
  {
    test: (rel) => /^\.github\/workflows(\/|$)/.test(rel),
    why: 'Workflows need a person to change them.',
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
    test: (rel) => rel === '.agents/pstack.json',
    why: "pstack's version is the owner's call: its files tell agents what to do.",
  },
];

/** The paths in one `git diff --numstat` name: `a/{b => c}/d` and `a => b` name two. */
export function namedPaths(name) {
  const braces = /^(.*)\{(.*) => (.*)\}(.*)$/.exec(name);
  if (braces) {
    const [, before, from, to, after] = braces;
    return [from, to].map((part) => `${before}${part}${after}`.replaceAll('//', '/'));
  }
  return name.split(' => ');
}
