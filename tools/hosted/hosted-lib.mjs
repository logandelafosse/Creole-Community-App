// Pure helpers for tools/hosted/run.mjs (tested in tools/__tests__/hosted-jobs.test.js).

/** `env` is what scripts/db calls the project, `variant` its key in apps/mobile/backends.json. */
export const TARGETS = {
  dev: { env: 'dev', variant: 'development' },
  live: { env: 'prod', variant: 'production' },
};

/** Each job, with the environment secrets it needs. The workflow gives a job only those. */
export const JOBS = {
  check: ['SUPABASE_DB_URL', 'SUPABASE_PUBLISHABLE_KEY'],
  migrate: ['SUPABASE_DB_URL', 'SUPABASE_PUBLISHABLE_KEY'],
  library: ['SUPABASE_DB_URL'],
  functions: ['SUPABASE_ACCESS_TOKEN'],
  'cron-secret': ['SUPABASE_DB_URL', 'SUPABASE_ACCESS_TOKEN'],
  'sentry-check': ['SENTRY_SETUP_TOKEN'],
  sentry: ['SENTRY_SETUP_TOKEN'],
};

/** One Sentry holds both projects, so its jobs run once, with dev's environment. */
const DEV_ONLY = ['sentry-check', 'sentry'];

/** What is wrong with the request, before anything runs. Names secrets, never values. */
export function jobProblems(job, target, env) {
  if (!Object.hasOwn(JOBS, job ?? '') || !Object.hasOwn(TARGETS, target ?? '')) {
    return [`Usage: run.mjs ${Object.keys(JOBS).join('|')} ${Object.keys(TARGETS).join('|')}`];
  }
  if (DEV_ONLY.includes(job) && target !== 'dev') {
    return [`Run ${job} on dev: one Sentry shows every project.`];
  }
  return JOBS[job]
    .filter((name) => !env[name])
    .map((name) => `The GitHub environment "${target}" has no secret ${name}.`);
}

/** A project's ref, from its address in backends.json. */
export function refOf(backend) {
  const ref = /^https:\/\/([a-z0-9]{20})\.supabase\.co\/?$/.exec(backend?.url ?? '')?.[1];
  if (!ref) throw new Error('apps/mobile/backends.json has no Supabase address for this project.');
  return ref;
}

/**
 * The environment of a script in scripts/db: the names it reads, and nothing
 * else of ours. KV_PUBLIC_LOG keeps what the database says out of the log.
 */
export function scriptEnv(target, backend, env) {
  const prefix = `SUPABASE_${TARGETS[target].env.toUpperCase()}`;
  return {
    PATH: env.PATH ?? '',
    HOME: env.HOME ?? '',
    KV_PUBLIC_LOG: '1',
    [`${prefix}_REF`]: refOf(backend),
    [`${prefix}_DB_URL`]: env.SUPABASE_DB_URL,
    [`${prefix}_URL`]: backend.url,
    ...(env.SUPABASE_PUBLISHABLE_KEY
      ? { [`${prefix}_PUBLISHABLE_KEY`]: env.SUPABASE_PUBLISHABLE_KEY }
      : {}),
  };
}

/** Arguments of a script in scripts/db. Live's typed ref is the owner's approval of the run. */
export function scriptArgs(target, backend, args, writes = false) {
  const confirm = writes && target === 'live' ? ['--confirm', refOf(backend)] : [];
  return [...args, '--env', TARGETS[target].env, ...confirm];
}

/** The passwords in a database URL, as written and decoded, so that GitHub hides both. */
export function passwordsIn(url) {
  const raw = /^postgres(?:ql)?:\/\/[^:/@\s]+:(.*)@[^@]*$/.exec(String(url).trim())?.[1];
  if (!raw) return [];
  let decoded = raw;
  try {
    decoded = decodeURIComponent(raw);
  } catch {
    // Not encoded: migrate-lib's passwordProblem says so later.
  }
  return [...new Set([raw, decoded])];
}

/** GitHub's command that hides a value in every later line of the log. */
export function maskCommand(value) {
  const escaped = value.replaceAll('%', '%25').replaceAll('\r', '%0D').replaceAll('\n', '%0A');
  return `::add-mask::${escaped}`;
}

/**
 * Why a run may not use this GitHub environment; empty when it is set up as
 * docs/deployment.md says. GitHub makes a missing environment by itself, open to
 * every branch, so each run looks first. `branches` are its deployment branch rules.
 * This finds a mistake; what keeps the secrets in is the environment's own rules.
 */
export function environmentProblems(target, environment, branches, owner) {
  const problems = [];
  const only = (branches ?? []).map((b) => `${b.type ?? 'branch'}:${b.name}`);
  if (!environment?.deployment_branch_policy?.custom_branch_policies) {
    problems.push('it must allow selected branches only');
  } else if (only.length !== 1 || only[0] !== 'branch:main') {
    problems.push('its only allowed branch must be main');
  }
  // Agents use the owner's GitHub account, which is an administrator's.
  const bypass = environment?.can_admins_bypass;
  if (bypass === true || (target === 'owner-review' && bypass !== false)) {
    problems.push('administrators must not be able to bypass its rules');
  }
  if (target === 'live' || target === 'owner-review') {
    const reviewers = (environment?.protection_rules ?? [])
      .filter((r) => r.type === 'required_reviewers')
      .flatMap((r) => r.reviewers ?? [])
      .map((r) => r.reviewer?.login);
    if (reviewers.length !== 1 || !owner || reviewers[0] !== owner) {
      problems.push("its only required reviewer must be the repo's owner");
    }
    // GitHub counts what an agent pushes as the owner's own, so this would lock him out.
    if ((environment?.protection_rules ?? []).some((r) => r.prevent_self_review === true)) {
      problems.push('"Prevent self-review" must be off, because agents push from his account');
    }
  }
  return problems;
}
