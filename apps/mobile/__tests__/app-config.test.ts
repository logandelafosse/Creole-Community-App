import fs from 'node:fs';
import path from 'node:path';

import { makeConfig, variantOf, VARIANTS } from '../app.config';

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
      expect(fs.existsSync(path.join(appDir, v.icon))).toBe(true);
      expect(fs.existsSync(path.join(appDir, v.androidForeground))).toBe(true);
    }
  });

  test('the EAS project id is only set when given', () => {
    expect(makeConfig('production').extra).toEqual({ variant: 'production' });
    expect(makeConfig('production', 'abc').extra?.eas).toEqual({ projectId: 'abc' });
  });

  test('the config reads no environment value but the variant and EAS project id', () => {
    const source = fs.readFileSync(path.join(appDir, 'app.config.ts'), 'utf8');
    const names = [...source.matchAll(/process\.env\.(\w+)/g)].map((m) => m[1]);
    expect(new Set(names)).toEqual(new Set(['APP_VARIANT', 'EAS_PROJECT_ID']));
  });
});

describe('eas.json', () => {
  test('has development, preview and production profiles', () => {
    expect(Object.keys(eas.build)).toEqual(['development', 'preview', 'production']);
    expect(eas.build.development.developmentClient).toBe(true);
  });

  test('each profile picks a known variant and an EAS environment', () => {
    for (const profile of Object.values<Record<string, any>>(eas.build)) {
      expect(Object.keys(VARIANTS)).toContain(profile.env.APP_VARIANT);
      expect(['development', 'preview', 'production']).toContain(profile.environment);
    }
    expect(eas.build.production.env.APP_VARIANT).toBe('production');
  });

  test('no profile carries a client setting or secret value', () => {
    for (const profile of Object.values<Record<string, any>>(eas.build)) {
      expect(Object.keys(profile.env)).toEqual(['APP_VARIANT']);
    }
  });
});
