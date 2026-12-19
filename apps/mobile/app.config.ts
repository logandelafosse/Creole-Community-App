import type { ExpoConfig } from 'expo/config';

// The design's colour tokens (docs/design/README.md). The config runs in Node,
// outside the app's bundler, so it reads the Tailwind config file directly.
// eslint-disable-next-line @typescript-eslint/no-require-imports, layers/imports
const { colors } = require('../../packages/ui/tailwind.config.js') as {
  colors: Record<string, string>;
};

// Which app this build is. EAS build profiles set APP_VARIANT (see eas.json);
// local runs default to development. Bundle identifiers are placeholders
// until Logan confirms them (docs/agents/session-facts.md).
export const VARIANTS = {
  development: {
    name: 'Creole Community (Dev)',
    bundleId: 'org.creolecommunity.app.dev',
    scheme: 'creolecommunity-dev',
    icon: './assets/icon-dev.png',
    androidForeground: './assets/android-icon-foreground-dev.png',
  },
  production: {
    name: 'Creole Community',
    bundleId: 'org.creolecommunity.app',
    scheme: 'creolecommunity',
    icon: './assets/icon.png',
    androidForeground: './assets/android-icon-foreground.png',
  },
} as const;

export type Variant = keyof typeof VARIANTS;

export function variantOf(value: string | undefined): Variant {
  const v = value ?? 'development';
  if (v in VARIANTS) return v as Variant;
  throw new Error(`Unknown APP_VARIANT "${v}". Use one of: ${Object.keys(VARIANTS).join(', ')}.`);
}

/**
 * The path the web app is served below, such as /Creole-Community-App on a
 * GitHub Pages project site (K104); nothing when it is served at the root.
 */
export function webBaseUrl(value: string | undefined): string | undefined {
  const v = (value ?? '').trim();
  if (!v) return undefined;
  if (!/^(\/[A-Za-z0-9_-][A-Za-z0-9._-]*)+$/.test(v) || /\/\.\.?(\/|$)/.test(v)) {
    throw new Error(`WEB_BASE_URL "${v}" must be a path like /name, with no trailing slash.`);
  }
  return v;
}

export function makeConfig(variant: Variant, easProjectId?: string, baseUrl?: string): ExpoConfig {
  const v = VARIANTS[variant];
  return {
    name: v.name,
    slug: 'creole-community-app',
    scheme: v.scheme,
    version: '0.1.0',
    orientation: 'portrait',
    icon: v.icon,
    userInterfaceStyle: 'automatic',
    ios: {
      supportsTablet: true,
      bundleIdentifier: v.bundleId,
      // Sign in with Apple uses the system sheet on iOS (K27).
      usesAppleSignIn: true,
      // The App Store age signal for the age gate (K29).
      entitlements: { 'com.apple.developer.declared-age-range': true },
    },
    android: {
      package: v.bundleId,
      adaptiveIcon: {
        backgroundColor: colors.background,
        foregroundImage: v.androidForeground,
        backgroundImage: './assets/android-icon-background.png',
        monochromeImage: './assets/android-icon-monochrome.png',
      },
      predictiveBackGestureEnabled: false,
      // Add to calendar opens the calendar app with an intent, which needs no
      // calendar permission; the expo-calendar plugin below would add both.
      blockedPermissions: ['android.permission.READ_CALENDAR', 'android.permission.WRITE_CALENDAR'],
    },
    // One page for every path (ADR 0012): the host answers any path with
    // index.html (tools/release/prepare-web.js). Members only, so nothing
    // needs to be rendered for search engines.
    web: {
      favicon: './assets/favicon.png',
      output: 'single',
    },
    plugins: [
      // No /_sitemap screen: it would list every route outside the gate.
      ['expo-router', { sitemap: false }],
      'expo-apple-authentication',
      'expo-secure-store',
      'expo-web-browser',
      // Push (K71): the Android channel is made in code; FCM v1 and APNs keys go in EAS credentials.
      'expo-notifications',
      // Add to calendar opens the system's new-event screen for one event. iOS 17
      // and later need no calendar access for it; iOS 16 asks for access then.
      // The app never reads calendars or reminders.
      [
        'expo-calendar',
        {
          writeOnlyAccess: true,
          calendarPermission:
            'Creole Community adds an event to your calendar only when you tap Add to calendar.',
          writeOnlyCalendarPermission:
            'Creole Community adds an event to your calendar only when you tap Add to calendar.',
          remindersPermission: 'Creole Community does not read or change your reminders.',
        },
      ],
      // Photos are picked with the system picker; no camera or microphone.
      [
        'expo-image-picker',
        {
          photosPermission:
            'Creole Community opens your photos only when you choose one for your profile or a post.',
          cameraPermission: false,
          microphonePermission: false,
        },
      ],
    ],
    experiments: {
      typedRoutes: true,
      ...(baseUrl ? { baseUrl } : {}),
    },
    // Public values only. Client settings (EXPO_PUBLIC_*) come from EAS
    // environments at build time, never from this file.
    extra: {
      variant,
      ...(easProjectId ? { eas: { projectId: easProjectId } } : {}),
    },
  };
}

export default makeConfig(
  variantOf(process.env.APP_VARIANT),
  process.env.EAS_PROJECT_ID,
  webBaseUrl(process.env.WEB_BASE_URL),
);
