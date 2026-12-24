import Constants from 'expo-constants';

/**
 * Whether this is the dev version (app.config.ts, APP_VARIANT): Nouzòt (Dev),
 * and every local run, in Expo Go too. False when the config doesn't say, so
 * the version members use never calls itself dev.
 */
export function isDevVersion(): boolean {
  return Constants.expoConfig?.extra?.variant === 'development';
}
