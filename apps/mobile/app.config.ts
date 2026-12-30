import type { ExpoConfig } from 'expo/config';

import backends from './backends.json';

// Which app this build is. EAS build profiles set APP_VARIANT (see eas.json);
// local runs default to development. App name and bundle identifiers are
// Logan's (2026-12-19, docs/agents/session-facts.md); a bundle identifier
// can't change after the first store upload.
export const VARIANTS = {
  development: {
    name: 'Nouzòt (Dev)',
    bundleId: 'app.nouzot.community.dev',
    scheme: 'nouzot-dev',
    icon: './assets/icon-dev.png',
    iconDark: './assets/icon-dark-dev.png',
    iconTinted: './assets/icon-tinted-dev.png',
    androidForeground: './assets/android-icon-foreground-dev.png',
  },
  production: {
    name: 'Nouzòt',
    bundleId: 'app.nouzot.community',
    scheme: 'nouzot',
    icon: './assets/icon.png',
    iconDark: './assets/icon-dark.png',
    iconTinted: './assets/icon-tinted.png',
    androidForeground: './assets/android-icon-foreground.png',
  },
} as const;

/**
 * Logan's project on Expo, which holds the builds and gives phones their push
 * tokens. Public, not a secret; both variants share it. EAS_PROJECT_ID overrides
 * it, for a copy of the app that belongs to another Expo account.
 */
export const EAS_PROJECT_ID = '596356d0-50f5-4f10-818d-9ad1eac9cc60';

export type Variant = keyof typeof VARIANTS;

// The grounds of the app icon in light and dark mode. The splash uses the same
// two, so opening the app looks like the icon it was opened from (Logan,
// 2026-12-23). Not theme tokens: no screen draws on them. The app config is
// read by Node at build time and can't load the kit's tokens, and the splash
// isn't a screen, so the colours are written here once.
/* eslint-disable no-restricted-syntax */
export const ICON_GROUND = '#FFFFFF';
export const ICON_GROUND_DARK = '#1E1238';
/* eslint-enable no-restricted-syntax */

// The app icon (Logan, 2026-12-29, until an artist's final design): a purple
// iris with yellow signals, in front of green leaves that make an N, on white.
// iOS swaps to the dark version in dark mode; Android has no dark icon, so its
// adaptive icon stays white, which its background image holds.

export function variantOf(value: string | undefined): Variant {
  const v = value ?? 'development';
  if (v in VARIANTS) return v as Variant;
  throw new Error(`Unknown APP_VARIANT "${v}". Use one of: ${Object.keys(VARIANTS).join(', ')}.`);
}

/**
 * Stops a build or a dev server that would mix dev and live: the app members
 * use connects only to the live project, and the dev version never does. No
 * address is fine (sample data, CI), and so is any other one in the dev version
 * (the local stack, someone's own project). Both addresses are in backends.json.
 */
export function checkBackend(variant: Variant, url: string | undefined): void {
  const v = (url ?? '').trim();
  if (!v) return;
  const host = URL.canParse(v) ? new URL(v).host : v;
  const live = new URL(backends.production.url).host;
  if ((variant === 'production') === (host === live)) return;
  const what =
    variant === 'production'
      ? `This is the live app (APP_VARIANT=production), but it would connect to ${host}, not the live database.`
      : 'This is the dev version, but it would connect to the live database.';
  throw new Error(
    `${what} Use npm run dev, live, build:dev, build:testflight or build:live from the top folder; ` +
      'for the web app, set APP_VARIANT and EXPO_PUBLIC_SUPABASE_URL to the same one. ' +
      "If Expo's settings are wrong, npm run setup:keys fixes them (docs/deployment.md).",
  );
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

export function makeConfig(
  variant: Variant,
  easProjectId?: string,
  baseUrl?: string,
  sentryUpload = false,
): ExpoConfig {
  const v = VARIANTS[variant];
  return {
    name: v.name,
    slug: 'nouzot',
    scheme: v.scheme,
    version: '0.1.0',
    orientation: 'portrait',
    icon: v.icon,
    userInterfaceStyle: 'automatic',
    ios: {
      icon: { light: v.icon, dark: v.iconDark, tinted: v.iconTinted },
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
        foregroundImage: v.androidForeground,
        backgroundImage: './assets/android-icon-background.png',
        monochromeImage: './assets/android-icon-monochrome.png',
      },
      predictiveBackGestureEnabled: false,
      // Add to calendar opens the calendar app with an intent, which needs no
      // calendar permission; the expo-calendar plugin below would add both.
      // The camera: see expo-image-picker below.
      blockedPermissions: [
        'android.permission.READ_CALENDAR',
        'android.permission.WRITE_CALENDAR',
        'android.permission.CAMERA',
      ],
    },
    // One page for every path (ADR 0012): the host answers any path with
    // index.html (tools/release/prepare-web.js). Members only, so nothing
    // needs to be rendered for search engines.
    web: {
      favicon: './assets/favicon.png',
      output: 'single',
    },
    plugins: [
      // Crash reports (src/reporting.ts). The build uploads what turns a stack
      // trace back into our code when it has SENTRY_AUTH_TOKEN, an EAS secret;
      // without the token it skips the upload instead of failing.
      [
        '@sentry/react-native/expo',
        {
          organization: 'logan-delafosse',
          project: 'creole-community-app',
          disableAutoUpload: !sentryUpload,
        },
      ],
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
            'Nouzòt adds an event to your calendar only when you tap Add to calendar.',
          writeOnlyCalendarPermission:
            'Nouzòt adds an event to your calendar only when you tap Add to calendar.',
          remindersPermission: 'Nouzòt does not read or change your reminders.',
        },
      ],
      // The iris on the icon's ground while the app starts. Expo Go shows the app icon
      // instead; check it on a release build (docs.expo.dev, SplashScreen).
      [
        'expo-splash-screen',
        {
          image: './assets/splash-icon.png',
          imageWidth: 200,
          resizeMode: 'contain',
          backgroundColor: ICON_GROUND,
          dark: { image: './assets/splash-icon-dark.png', backgroundColor: ICON_GROUND_DARK },
        },
      ],
      // Photos are picked with the system picker; no camera or microphone. iOS
      // still gets a camera text: expo-image-picker holds camera code, and Apple
      // refuses an upload that has some without the text (ITMS-90683). The app
      // never asks for the camera, so nobody sees it. Android blocks it above.
      [
        'expo-image-picker',
        {
          photosPermission:
            'Nouzòt opens your photos only when you choose one for your profile or a post.',
          cameraPermission: 'Nouzòt does not use your camera.',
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

checkBackend(variantOf(process.env.APP_VARIANT), process.env.EXPO_PUBLIC_SUPABASE_URL);

export default makeConfig(
  variantOf(process.env.APP_VARIANT),
  process.env.EAS_PROJECT_ID || EAS_PROJECT_ID,
  webBaseUrl(process.env.WEB_BASE_URL),
  !!process.env.SENTRY_AUTH_TOKEN,
);
