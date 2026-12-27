// Pure helpers for tools/app/app.mjs (tested in tools/__tests__/app-commands.test.js).

export const URL_NAME = 'EXPO_PUBLIC_SUPABASE_URL';
export const KEY_NAME = 'EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY';

/** Expo's command line, at one version. Moved by hand: docs/contributing.md, "Dependencies". */
export const EAS_CLI = 'eas-cli@28.5.0';

/** The profile of eas.json that builds Nouzòt (Dev) for iPhones through TestFlight, on dev. */
export const TESTFLIGHT = 'testflight';

/** The two databases. `variant` is a key of apps/mobile/backends.json, `profile` one of eas.json. */
export const TARGETS = {
  dev: {
    variant: 'development',
    profile: 'preview',
    environments: ['preview', 'development'],
    savedAs: 'DEV_PUBLISHABLE_KEY',
  },
  live: {
    variant: 'production',
    profile: 'production',
    environments: ['production'],
    savedAs: 'LIVE_PUBLISHABLE_KEY',
  },
};

export const ENVIRONMENTS = Object.values(TARGETS).flatMap((t) => t.environments);

/** Why this text can't be a project's publishable key, or null. Never repeats the text. */
export function keyProblem(text) {
  if (/^sb_secret_/.test(text) || /^eyJ/.test(text)) {
    return 'That is not the publishable key. Copy the one that starts with sb_publishable_.';
  }
  if (!/^sb_publishable_[A-Za-z0-9_-]{10,}$/.test(text)) {
    return 'A publishable key starts with sb_publishable_ and has no spaces.';
  }
  return null;
}

/** What the project's answer (readExposedSchemas) says about the key: ok, wrong or unknown. */
export function keyVerdict({ schemas, error }) {
  if (schemas) return 'ok';
  return /^HTTP 40[13]\b/.test(error ?? '') ? 'wrong' : 'unknown';
}

/** The app's settings for one database. */
export function appEnv(backend, variant, key) {
  return { APP_VARIANT: variant, [URL_NAME]: backend.url, [KEY_NAME]: key };
}

/** Whether two project addresses are the same one, with or without a slash at the end. */
export function sameUrl(a, b) {
  return URL.canParse(a) && URL.canParse(b) && new URL(a).origin === new URL(b).origin;
}

/** What is wrong with an Expo environment's two values; empty when they are right. */
export function envProblems(backend, env, savedKey) {
  const problems = [];
  if (!env[URL_NAME]) problems.push(`${URL_NAME} is missing`);
  else if (!sameUrl(env[URL_NAME], backend.url)) {
    problems.push(`${URL_NAME} is not the ${backend.name} database`);
  }
  if (!env[KEY_NAME]) problems.push(`${KEY_NAME} is missing`);
  else if (savedKey && env[KEY_NAME] !== savedKey) {
    problems.push(`${KEY_NAME} is not the ${backend.name} key saved on this computer`);
  }
  return problems;
}

/** The apps/mobile/.env.keys file. */
export function keysFile(keys) {
  const lines = [
    '# Written by `npm run setup:keys`. Git ignores this file; keep it that way.',
    ...Object.values(TARGETS)
      .filter((t) => keys[t.savedAs])
      .map((t) => `${t.savedAs}=${keys[t.savedAs]}`),
  ];
  return `${lines.join('\n')}\n`;
}

/** Arguments of `expo start`: Expo Go, unless another way to open the app is asked for. */
export function startArgs(args) {
  const chosen = args.some((a) => ['--go', '-g', '--dev-client', '-d', '--web', '-w'].includes(a));
  return ['expo', 'start', ...(chosen ? [] : ['--go']), ...args];
}

/**
 * Arguments of `eas build`: Android, unless ios or all comes first or --platform is given.
 * TestFlight is for iPhones only: that profile builds for iOS, and eas refuses a second platform.
 */
export function buildArgs(profile, args) {
  if (profile === TESTFLIGHT) return ['build', '--platform', 'ios', '--profile', profile, ...args];
  const [first, ...rest] = args;
  const named = ['android', 'ios', 'all'].includes(first);
  const flagged = args.some((a) => /^(--platform|-p)(=|$)/.test(a));
  const platform = named ? first : 'android';
  return [
    'build',
    ...(flagged && !named ? [] : ['--platform', platform]),
    '--profile',
    profile,
    ...(named ? rest : args),
  ];
}

/** Whether `eas env:delete` failed only because there is no such variable. */
export function alreadyGone(args, text) {
  return text.includes(`Variable "${args[args.indexOf('--variable-name') + 1]}" not found`);
}

/** The eas commands that make each Expo environment hold its own database's values. */
export function expoChanges(backends, keys) {
  const names = [URL_NAME, KEY_NAME];
  // A variable can cover several environments, and `env:set` would then change
  // them all, so the old ones go first (docs.expo.dev/guides/using-supabase).
  const remove = ENVIRONMENTS.flatMap((environment) =>
    names.map((name) => [
      'env:delete',
      '--variable-name',
      name,
      '--variable-environment',
      environment,
      '--non-interactive',
    ]),
  );
  const set = Object.values(TARGETS).flatMap((t) => {
    const values = appEnv(backends[t.variant], t.variant, keys[t.savedAs]);
    return names.map((name) => [
      'env:set',
      '--name',
      name,
      '--value',
      values[name],
      ...t.environments.flatMap((environment) => ['--environment', environment]),
      '--visibility',
      'plaintext',
      '--type',
      'string',
      '--non-interactive',
    ]);
  });
  return { remove, set };
}
