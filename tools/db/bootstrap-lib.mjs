// Pure helpers for scripts/db/bootstrap.mjs (tested in tools/__tests__).
import { ENVS, redact } from './migrate-lib.mjs';

export const USAGE = [
  'Usage:',
  '  bootstrap.mjs invites --env dev|prod|local --count <1-500> [--max-uses <1-10000>] [--confirm <prod-ref>]',
  '  bootstrap.mjs admin --env dev|prod|local --email <sign-in email> [--confirm <prod-ref>]',
].join('\n');

const FLAGS = {
  invites: ['--env', '--count', '--max-uses', '--confirm'],
  admin: ['--env', '--email', '--confirm'],
};

function wholeNumber(text, min, max) {
  if (!/^\d+$/.test(text ?? '')) return null;
  const n = Number(text);
  return n >= min && n <= max ? n : null;
}

/** { command, env, count, maxUses | email, confirm? } or { error }. */
export function parseBootstrapArgs(argv) {
  const [command, ...rest] = argv;
  if (!FLAGS[command]) return { error: USAGE };
  const raw = {};
  for (let i = 0; i < rest.length; i += 2) {
    if (!FLAGS[command].includes(rest[i])) return { error: `Unknown argument: ${rest[i]}` };
    raw[rest[i]] = rest[i + 1];
  }
  const env = raw['--env'];
  if (!ENVS.includes(env)) return { error: 'Give --env dev, --env prod or --env local.' };
  const opts = { command, env };
  if (command === 'invites') {
    opts.count = wholeNumber(raw['--count'], 1, 500);
    if (opts.count === null) return { error: 'Give --count, a whole number from 1 to 500.' };
    opts.maxUses = raw['--max-uses'] === undefined ? 1 : wholeNumber(raw['--max-uses'], 1, 10000);
    if (opts.maxUses === null) return { error: 'Give --max-uses, a whole number from 1 to 10000.' };
  } else {
    const email = (raw['--email'] ?? '').trim();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return { error: 'Give --email, the email the account signs in with.' };
    }
    opts.email = email;
  }
  if (raw['--confirm'] !== undefined) opts.confirm = raw['--confirm'];
  return opts;
}

const REFUSALS = {
  'kv:not_found': 'No account signs in with that email. Sign up in the app first.',
  'kv:not_active':
    'That account has not finished sign-up (age, invite code, rules). Finish it in the app first.',
  'kv:admin_exists':
    'The project already has an admin. Name more admins on the admin screen, which logs them.',
  'kv:invalid': 'The request was not valid (or more than one account signs in with that email).',
  'kv:forbidden': 'Only an admin can own the seeded groups.',
};

/** A plain message for a database error (psql-style text); passwords hidden. */
export function errorMessage(stderr) {
  const code = /kv:[a-z_]+/.exec(String(stderr))?.[0];
  return REFUSALS[code] ?? `Database error:\n${redact(stderr)}`;
}
