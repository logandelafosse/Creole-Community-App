import fs from 'node:fs';
import path from 'node:path';

import appConfig, {
  checkBackend,
  EAS_PROJECT_ID,
  makeConfig,
  variantOf,
  VARIANTS,
  webBaseUrl,
} from '../app.config';
import backends from '../backends.json';

const appDir = path.resolve(__dirname, '..');
const eas = JSON.parse(fs.readFileSync(path.join(appDir, 'eas.json'), 'utf8'));

describe('app variants', () => {
  test('local runs default to the development variant', () => {
    expect(variantOf(undefined)).toBe('development');
    expect(variantOf('production')).toBe('production');
    expect(() => variantOf('staging')).toThrow('Unknown APP_VARIANT');
  });

  test('dev and prod install side by side', () => {
    const dev = makeConfig('development');
    const prod = makeConfig('production');
    expect(dev.ios?.bundleIdentifier).not.toBe(prod.ios?.bundleIdentifier);
    expect(dev.android?.package).not.toBe(prod.android?.package);
    expect(dev.scheme).not.toBe(prod.scheme);
    expect(dev.name).not.toBe(prod.name);
    expect(dev.icon).not.toBe(prod.icon);
  });

  test('every icon a variant names exists', () => {
    for (const v of Object.values(VARIANTS)) {
      for (const icon of [v.icon, v.iconDark, v.iconTinted]) {
        expect(fs.existsSync(path.join(appDir, icon))).toBe(true);
      }
      expect(fs.existsSync(path.join(appDir, v.androidForeground))).toBe(true);
    }
  });

  test('iOS has light, dark and tinted icons for each variant', () => {
    for (const variant of ['development', 'production'] as const) {
      const v = VARIANTS[variant];
      expect(makeConfig(variant).ios?.icon).toEqual({
        light: v.icon,
        dark: v.iconDark,
        tinted: v.iconTinted,
      });
    }
    expect(VARIANTS.development.iconDark).not.toBe(VARIANTS.production.iconDark);
  });

  test('the EAS project id is only set when given', () => {
    expect(makeConfig('production').extra).toEqual({ variant: 'production' });
    expect(makeConfig('production', 'abc').extra?.eas).toEqual({ projectId: 'abc' });
  });

  test("a build with no setting of its own belongs to Logan's Expo project", () => {
    expect(EAS_PROJECT_ID).toMatch(/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/);
    expect(appConfig.extra?.eas).toEqual({
      projectId: process.env.EAS_PROJECT_ID || EAS_PROJECT_ID,
    });
  });

  test('Add to calendar: English usage strings for iOS, no calendar permission on Android', () => {
    const config = makeConfig('production');
    const plugin = config.plugins?.find((p) => Array.isArray(p) && p[0] === 'expo-calendar') as
      [string, Record<string, unknown>] | undefined;
    expect(plugin?.[1]).toMatchObject({ writeOnlyAccess: true });
    for (const key of [
      'calendarPermission',
      'writeOnlyCalendarPermission',
      'remindersPermission',
    ]) {
      // English only; the app's name, Nouzòt (Logan, 2026-12-19), is a proper name.
      expect(String(plugin?.[1][key]).replaceAll('Nouzòt', '')).toMatch(/^[\x20-\x7E]+$/);
    }
    // The new-event screen opens with an intent, which needs no calendar permission.
    expect(config.android?.blockedPermissions).toEqual(
      expect.arrayContaining([
        'android.permission.READ_CALENDAR',
        'android.permission.WRITE_CALENDAR',
      ]),
    );
  });

  test('photos: iOS has a camera text for the store, and no phone gives the app its camera', () => {
    const config = makeConfig('production');
    const plugin = config.plugins?.find((p) => Array.isArray(p) && p[0] === 'expo-image-picker') as
      [string, Record<string, unknown>] | undefined;
    // Apple refuses an upload with camera code and no text (ITMS-90683).
    expect(plugin?.[1].cameraPermission).toEqual(expect.stringContaining('does not use'));
    expect(plugin?.[1].microphonePermission).toBe(false);
    expect(config.android?.blockedPermissions).toContain('android.permission.CAMERA');
  });

  test('Sentry uploads what makes a trace readable only when the build has its token', () => {
    const plugin = (config: ReturnType<typeof makeConfig>) =>
      config.plugins?.find((p) => Array.isArray(p) && p[0] === '@sentry/react-native/expo')?.[1];
    expect(plugin(makeConfig('production'))).toMatchObject({ disableAutoUpload: true });
    expect(plugin(makeConfig('production', undefined, undefined, true))).toMatchObject({
      disableAutoUpload: false,
    });
  });

  test('the config reads no environment value but these, and only whether the token is set', () => {
    const source = fs.readFileSync(path.join(appDir, 'app.config.ts'), 'utf8');
    const names = [...source.matchAll(/process\.env\.(\w+)/g)].map((m) => m[1]);
    expect(new Set(names)).toEqual(
      new Set([
        'APP_VARIANT',
        'EAS_PROJECT_ID',
        'EXPO_PUBLIC_SUPABASE_URL',
        'WEB_BASE_URL',
        'SENTRY_AUTH_TOKEN',
      ]),
    );
    expect(source.match(/.*process\.env\.SENTRY_AUTH_TOKEN.*/g)).toEqual([
      '  !!process.env.SENTRY_AUTH_TOKEN,',
    ]);
  });
});

describe('dev and live never mix', () => {
  const dev = backends.development.url;
  const live = backends.production.url;

  test('each version may use its own database, or none', () => {
    expect(new URL(dev).host).not.toBe(new URL(live).host);
    expect(() => checkBackend('development', dev)).not.toThrow();
    expect(() => checkBackend('production', live)).not.toThrow();
    expect(() => checkBackend('production', `${live}/`)).not.toThrow();
    for (const none of [undefined, '', ' ']) {
      expect(() => checkBackend('development', none)).not.toThrow();
      expect(() => checkBackend('production', none)).not.toThrow();
    }
  });

  test('the dev version may use a local stack or another project, never live', () => {
    for (const url of ['http://127.0.0.1:54321', 'http://10.0.2.2:54321', 'https://x.example']) {
      expect(() => checkBackend('development', url)).not.toThrow();
    }
    expect(() => checkBackend('development', live)).toThrow('connect to the live database');
    expect(() => checkBackend('development', ` ${live}/ `)).toThrow('setup:keys');
  });

  test('the live app refuses every other address', () => {
    for (const url of [dev, 'http://127.0.0.1:54321', 'https://x.example', 'not an address']) {
      expect(() => checkBackend('production', url)).toThrow('not the live database');
    }
  });

  test('loading the config checks the two settings', () => {
    const before = { ...process.env };
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const load = () => jest.isolateModules(() => void require('../app.config'));
    try {
      process.env.APP_VARIANT = 'production';
      process.env.EXPO_PUBLIC_SUPABASE_URL = dev;
      expect(load).toThrow('not the live database');
      process.env.EXPO_PUBLIC_SUPABASE_URL = live;
      expect(load).not.toThrow();
    } finally {
      process.env = before;
    }
  });
});

describe('web (K104)', () => {
  test('the web app is one page that any path can load', () => {
    expect(makeConfig('production').web?.output).toBe('single');
  });

  test("Expo Router's /_sitemap screen is off, so no route list shows outside the gate", () => {
    const plugin = makeConfig('production').plugins?.find(
      (p) => p === 'expo-router' || (Array.isArray(p) && p[0] === 'expo-router'),
    );
    expect(plugin).toEqual(['expo-router', { sitemap: false }]);
    expect(fs.existsSync(path.join(appDir, 'app', '+not-found.tsx'))).toBe(true);
  });

  test('a base path is set only when the host serves the app below one', () => {
    expect(makeConfig('production').experiments).toEqual({ typedRoutes: true });
    expect(makeConfig('production', undefined, '/Creole-Community-App').experiments).toEqual({
      typedRoutes: true,
      baseUrl: '/Creole-Community-App',
    });
  });

  test('WEB_BASE_URL is a path like /name, or nothing', () => {
    expect(webBaseUrl(undefined)).toBeUndefined();
    expect(webBaseUrl(' ')).toBeUndefined();
    expect(webBaseUrl('/Creole-Community-App')).toBe('/Creole-Community-App');
    expect(webBaseUrl('/a/b')).toBe('/a/b');
    for (const bad of ['app', '/app/', 'https://x.github.io/app', '/a b', '/..']) {
      expect(() => webBaseUrl(bad)).toThrow('WEB_BASE_URL');
    }
  });
});

describe('eas.json', () => {
  test('has development, preview, testflight and production profiles', () => {
    expect(Object.keys(eas.build)).toEqual(['development', 'preview', 'testflight', 'production']);
    expect(eas.build.development.developmentClient).toBe(true);
  });

  test('each profile picks a known variant and an EAS environment', () => {
    for (const profile of Object.values<Record<string, any>>(eas.build)) {
      expect(Object.keys(VARIANTS)).toContain(profile.env.APP_VARIANT);
      expect(['development', 'preview', 'production']).toContain(profile.environment);
    }
    expect(eas.build.production.env.APP_VARIANT).toBe('production');
  });

  test('a store build of the dev version and the live app are two different apps', () => {
    // App Store Connect keeps one record per bundle ID, so a TestFlight build
    // of the dev version never lands in the store app's record.
    const idOf = (profile: string) =>
      makeConfig(variantOf(eas.build[profile].env.APP_VARIANT)).ios?.bundleIdentifier;
    expect(eas.build.testflight.distribution).toBe('store');
    expect(idOf('testflight')).toBe(VARIANTS.development.bundleId);
    expect(idOf('testflight')).not.toBe(idOf('production'));
  });

  test('no profile carries a client setting or secret value', () => {
    for (const profile of Object.values<Record<string, any>>(eas.build)) {
      expect(Object.keys(profile.env)).toEqual(['APP_VARIANT']);
    }
  });
});

describe('splash screen', () => {
  // The splash looks like the icon (Logan, 2026-12-23): white, and dark in dark mode.
  test("the iris on the icon's ground, in light and dark", () => {
    for (const variant of ['development', 'production'] as const) {
      const plugin = makeConfig(variant).plugins?.find(
        (p) => Array.isArray(p) && p[0] === 'expo-splash-screen',
      ) as [string, Record<string, any>] | undefined;
      expect(plugin?.[1]).toMatchObject({
        image: './assets/splash-icon.png',
        backgroundColor: '#FFFFFF',
        dark: { image: './assets/splash-icon-dark.png', backgroundColor: '#1E1238' },
      });
      for (const image of [plugin![1].image, plugin![1].dark.image]) {
        expect(fs.existsSync(path.join(appDir, image))).toBe(true);
      }
    }
  });
});
