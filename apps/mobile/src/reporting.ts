import { configureReporting, type ReportProvider } from '@kv/kernel';
import Constants from 'expo-constants';
import { Platform } from 'react-native';

import { countStoriesWith } from './stories';

// Where errors are reported, and stories counted (stories.ts): Sentry (sentry.ts), in phone builds that
// have EXPO_PUBLIC_SENTRY_DSN, an EAS environment value. A build without it sends
// nothing, and the bundler leaves Sentry out of it. So it is with the web app: Sentry
// would add more than half to what a browser loads. Expo Go never loads it either,
// unless it runs a non-development bundle, and then without native crashes.

/** The names health-watch uses too, so Sentry shows one list of environments. */
const ENVIRONMENTS: Record<string, string> = { development: 'dev', production: 'prod' };

let traceScreen: ((segments: string) => void) | null = null;

/** A screen has just opened: traces.ts times it. */
export function screenOpened(segments: string): void {
  try {
    traceScreen?.(segments);
  } catch {
    // Nor may it stop a screen.
  }
}

function startTraces(): void {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const traces = require('./traces') as typeof import('./traces');
    traces.traceStart();
    traceScreen = traces.traceScreen;
  } catch {
    // Errors are reported without it.
  }
}

function makeProvider(environment: string): ReportProvider | null {
  if (process.env.EXPO_PUBLIC_SENTRY_DSN && Platform.OS !== 'web') {
    try {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const sentry = require('./sentry') as typeof import('./sentry');
      const provider = sentry.startSentry(process.env.EXPO_PUBLIC_SENTRY_DSN, environment);
      countStoriesWith(sentry.countStory);
      startTraces();
      return provider;
    } catch {
      // Reporting must never stop the app from opening.
    }
  }
  return null;
}

/** Reporting is off in local development and in Jest. */
export function startReporting(isDev: boolean = __DEV__): void {
  const config = Constants.expoConfig;
  const variant = String(config?.extra?.variant ?? 'unknown');
  const environment = ENVIRONMENTS[variant] ?? variant;
  configureReporting({
    provider: isDev ? null : makeProvider(environment),
    release: config?.version ?? 'unknown',
    environment,
    enabled: !isDev,
  });
}
