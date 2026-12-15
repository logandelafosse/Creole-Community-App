import { configureReporting, type ReportProvider } from '@kv/kernel';
import Constants from 'expo-constants';

// The one file that names the error-reporting provider.
// None is connected yet: the tech spec assumes Sentry, which needs a project
// and DSN from Logan's account. Until then reports go nowhere.
const provider: ReportProvider | null = null;

/** Reporting is off in local development and in Jest. */
export function startReporting(isDev: boolean = __DEV__): void {
  const config = Constants.expoConfig;
  configureReporting({
    provider,
    release: config?.version ?? 'unknown',
    environment: String(config?.extra?.variant ?? 'unknown'),
    enabled: !isDev,
  });
}
