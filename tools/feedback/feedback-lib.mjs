// Pure helpers for the owner's feedback scripts in scripts/feedback (FB14;
// tested in tools/__tests__/feedback-scripts.test.js). Nothing here connects,
// runs a command or prints.
import { ENVS } from '../db/migrate-lib.mjs';

const ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';
const REFERENCE = new RegExp(`^[${ALPHABET}]{3}-[${ALPHABET}]{3}$`);

/** A reference such as 7KQ-4M2, upper-cased and trimmed; null when it can't be one. */
export function normalizeReference(text) {
  const ref = String(text ?? '')
    .trim()
    .toUpperCase();
  return REFERENCE.test(ref) ? ref : null;
}

/** Reads `--flag value` pairs; each flag at most once and from the allowed list. */
function readFlags(argv, allowed, switches = []) {
  const raw = {};
  for (let i = 0; i < argv.length; i += 1) {
    const flag = argv[i];
    if (!allowed.includes(flag) && !switches.includes(flag)) {
      return { error: `Unknown argument: ${flag}` };
    }
    if (flag in raw) return { error: `Give ${flag} once.` };
    if (switches.includes(flag)) raw[flag] = true;
    else {
      raw[flag] = argv[i + 1];
      i += 1;
    }
  }
  return { raw };
}

export const LOOKUP_USAGE = [
  'Usage:',
  '  node scripts/feedback/links.mjs --ref <reference> --env dev|prod|local',
  '  node scripts/feedback/contact.mjs --ref <reference> --env dev|prod|local',
].join('\n');

/** links.mjs and contact.mjs: { ref, env } or { error }. */
export function parseLookupArgs(argv) {
  if (argv.length === 0) return { error: LOOKUP_USAGE };
  const { raw, error } = readFlags(argv, ['--ref', '--env']);
  if (error) return { error };
  const ref = normalizeReference(raw['--ref']);
  if (!ref) return { error: 'Give --ref, the reference in the issue title (like 7KQ-4M2).' };
  const env = raw['--env'];
  if (!ENVS.includes(env)) return { error: 'Give --env dev, --env prod or --env local.' };
  return { ref, env };
}

export const LABELS_USAGE =
  'Usage: node scripts/feedback/labels.mjs --repo <owner/name of the private feedback repo> [--dry-run]';

/** labels.mjs: { repo, dryRun } or { error }. There is no default repo. */
export function parseLabelsArgs(argv) {
  const { raw, error } = readFlags(argv, ['--repo'], ['--dry-run']);
  if (error) return { error };
  const repo = raw['--repo'];
  if (!/^[A-Za-z0-9][A-Za-z0-9-]*\/[A-Za-z0-9._-]+$/.test(repo ?? '')) {
    return { error: `Give --repo as owner/name.\n${LABELS_USAGE}` };
  }
  return { repo, dryRun: raw['--dry-run'] === true };
}

/** The public code repo, refused whatever this checkout's remotes say. */
export const PUBLIC_CODE_REPO = 'logandelafosse/Creole-Community-App';

/**
 * owner/name at the end of a remote URL on any host (https, ssh, the scp form
 * git@host:owner/name, or a proxy path), lower-cased; null when it has none.
 */
export function remoteRepo(url) {
  const m = /[:/]([^/:\s]+)\/([^/\s]+?)(?:\.git)?\/*$/.exec(String(url ?? '').trim());
  return m ? `${m[1]}/${m[2]}`.toLowerCase() : null;
}

/**
 * Why labels.mjs must not write to `repo`, or null when it may. `remotes` is
 * the output of `git remote -v`. Refuses the public code repo, any repo a
 * remote of this checkout points at, and any repo when no remote can be read.
 */
export function codeRepoRefusal(repo, remotes) {
  const target = repo.toLowerCase();
  const refused = 'That is the public code repo. Give the private feedback repo.';
  if (target === PUBLIC_CODE_REPO.toLowerCase()) return refused;
  const repos = String(remotes ?? '')
    .split('\n')
    .map((line) => remoteRepo(line.trim().split(/\s+/)[1]))
    .filter(Boolean);
  if (repos.length === 0) {
    return "Could not read this checkout's git remotes, so the public code repo can't be ruled out. Run it from a clone of the code repo.";
  }
  return repos.includes(target) ? refused : null;
}

// The "Where in the app?" codes: AREAS in packages/feedback/src/item.ts and
// supabase/functions/send-feedback/handler.ts (the test keeps them equal).
const AREAS = [
  'home',
  'news',
  'events',
  'library',
  'community',
  'messages',
  'profile',
  'settings',
  'sign_in',
  'other',
];

/** Every label send-feedback puts on an issue (PRD 3.7; issueLabels in handler.ts). */
export const LABELS = [
  { name: 'feedback', color: 'C5DEF5', description: 'Sent from the app' },
  { name: 'needs-triage', color: 'FBCA04', description: 'Not sorted yet' },
  { name: 'kind:problem', color: 'D73A4A', description: "Something isn't working" },
  { name: 'kind:idea', color: 'A2EEEF', description: 'An idea' },
  ...AREAS.map((area) => ({
    name: `area:${area}`,
    color: 'BFD4F2',
    description: `Where in the app: ${area}`,
  })),
  ...['ios', 'android', 'web'].map((platform) => ({
    name: `platform:${platform}`,
    color: 'EDEDED',
    description: `Sent from ${platform}`,
  })),
  { name: 'crash', color: 'B60205', description: 'Marked as the app closing (crash exception)' },
  { name: 'signed-out', color: 'D4C5F9', description: 'Sent by a visitor who was not signed in' },
  { name: 'has-screenshots', color: 'F9D0C4', description: 'Screenshots in private storage' },
  { name: 'email-ok', color: '0E8A16', description: 'The sender allows an email reply' },
];

/** gh arguments that create (or, with --force, update) each label on `repo`. */
export function labelCommands(repo) {
  return LABELS.map((l) => [
    'label',
    'create',
    l.name,
    '--repo',
    repo,
    '--color',
    l.color,
    '--description',
    l.description,
    '--force',
  ]);
}

/** Name of the service role (or secret) key variable for an environment. */
export const serviceKeyName = (env) => `SUPABASE_${env.toUpperCase()}_SERVICE_ROLE_KEY`;

/**
 * Problems with the Storage API settings; empty when the API URL is the same
 * project as the database (or, for local, this machine) and a key is set.
 * Checked before the key is sent anywhere.
 */
export function checkApi(env, expectedRef, apiUrl, key) {
  const urlName = `SUPABASE_${env.toUpperCase()}_URL`;
  if (!apiUrl) return [`${urlName} is not set.`];
  if (!key) return [`${serviceKeyName(env)} is not set.`];
  let u;
  try {
    u = new URL(apiUrl);
  } catch {
    return [`${urlName} is not a URL.`];
  }
  if (env === 'local') {
    return /^(localhost|127\.0\.0\.1)$/.test(u.hostname)
      ? []
      : [`${urlName} must point at this machine for --env local.`];
  }
  const m = /^([a-z0-9]{20})\.supabase\.co$/.exec(u.hostname);
  if (u.protocol !== 'https:' || !m || u.port !== '')
    return [`${urlName} must be https://<project ref>.supabase.co.`];
  if (m[1] !== expectedRef) {
    return [
      `${urlName} points at project ${m[1]}, but SUPABASE_${env.toUpperCase()}_REF is ${expectedRef}.`,
    ];
  }
  return [];
}

/** The file to sign in a screenshot's folder (<account>/<media id>): only full.jpg exists. */
export const objectKey = (folder) => `${folder}/full.jpg`;

const base = (apiUrl) => String(apiUrl).replace(/\/+$/, '');

/** The Storage request that makes one signed link. */
export function signRequest(apiUrl, bucket, folder, seconds, key) {
  const object = objectKey(folder).split('/').map(encodeURIComponent).join('/');
  const headers = { apikey: key };
  // A legacy service role key is a JWT and goes as the bearer token too, as
  // supabase-js sends it; a new secret key (sb_secret_...) goes as apikey only.
  if (!key.startsWith('sb_')) headers.authorization = `Bearer ${key}`;
  headers['content-type'] = 'application/json';
  return {
    url: `${base(apiUrl)}/storage/v1/object/sign/${encodeURIComponent(bucket)}/${object}`,
    headers,
    body: JSON.stringify({ expiresIn: seconds }),
  };
}

/** The full link from Storage's answer ({ signedURL: '/object/sign/...' }); null otherwise. */
export function signedLink(apiUrl, answer) {
  const path = answer?.signedURL;
  if (typeof path !== 'string' || !path.startsWith('/object/sign/')) return null;
  return `${base(apiUrl)}/storage/v1${path}`;
}

/** feedback.screenshot_link_seconds, kept between 60 seconds and an hour (default 600). */
export function linkSeconds(value) {
  const n = Number.isInteger(value) ? value : 600;
  return Math.min(3600, Math.max(60, n));
}

/** Text with the key replaced by ***. */
export function hideKey(text, key) {
  return key ? String(text).split(key).join('***') : String(text);
}
