const { checkRepo, expoGoProblems, satisfies } = require('../expo-go/check');

const lockOf = (packages) => ({ packages: { '': {}, ...packages } });
const run = (packages, { bundled = {}, allow = [], native = () => true } = {}) =>
  expoGoProblems({ lock: lockOf(packages), bundled, allow, native });

describe('Expo Go guard', () => {
  it('passes on this repo: every native module is in Expo Go at its version', () => {
    expect(checkRepo()).toEqual([]);
  });

  it('reads the range forms the SDK list uses', () => {
    expect(satisfies('4.7.1', '4.7.1')).toBe(true);
    expect(satisfies('4.8.1', '4.7.1')).toBe(false);
    expect(satisfies('58.0.9', '~58.0.8')).toBe(true);
    expect(satisfies('58.0.8', '~58.1.0')).toBe(false);
    expect(satisfies('58.1.0', '~58.0.8')).toBe(false);
    expect(satisfies('15.1.1', '^15.0.2')).toBe(true);
    expect(satisfies('16.0.0', '^15.0.2')).toBe(false);
    expect(satisfies('0.13.4', '^0.13.0')).toBe(true);
    expect(satisfies('0.14.1', '^0.13.0')).toBe(false);
  });

  it('fails on a version outside the bundled range, as expo install --check does', () => {
    const problems = run(
      { 'node_modules/react-native-reanimated': { version: '4.8.1' } },
      { bundled: { 'react-native-reanimated': '4.7.1' } },
    );
    expect(problems).toEqual([expect.stringContaining('Expo Go has 4.7.1')]);
  });

  it('fails on a second, mismatched copy even when the app pins the right one', () => {
    const problems = run(
      {
        'apps/mobile/node_modules/react-native-worklets': { version: '0.13.0' },
        'node_modules/react-native-worklets': { version: '0.14.1' },
      },
      { bundled: { 'react-native-worklets': '0.13.0' } },
    );
    expect(problems).toEqual([expect.stringContaining('react-native-worklets@0.14.1')]);
  });

  it('fails on native code Expo Go does not have, and on modules it leaves out', () => {
    const problems = run(
      {
        'node_modules/some-native-sdk': { version: '1.0.0' },
        'node_modules/expo-dev-client': { version: '58.0.23' },
      },
      { bundled: { 'expo-dev-client': '~58.0.23' } },
    );
    expect(problems).toEqual([
      expect.stringContaining('some-native-sdk@1.0.0'),
      expect.stringContaining('expo-dev-client: not in Expo Go'),
    ]);
  });

  it('skips JS-only and dev-only packages', () => {
    const problems = run(
      {
        'node_modules/js-only': { version: '1.0.0' },
        'node_modules/native-test-tool': { version: '1.0.0', dev: true },
      },
      { native: (key) => key.endsWith('native-test-tool') },
    );
    expect(problems).toEqual([]);
  });

  it('skips native code that comes with expo or with an allow-listed package', () => {
    const problems = run(
      {
        'node_modules/expo': { version: '58.1.3', dependencies: { 'expo-modules-core': '1' } },
        'node_modules/expo-modules-core': { version: '58.2.2', dependencies: { 'expo-jsi': '1' } },
        'node_modules/expo-jsi': { version: '58.0.1' },
        'node_modules/dev-client': { version: '1.0.0', dependencies: { 'dev-menu': '1' } },
        'node_modules/dev-menu': { version: '1.0.0' },
      },
      {
        bundled: { 'expo-modules-core': '~58.2.2' },
        allow: [{ package: 'dev-client', reason: 'development builds only' }],
      },
    );
    expect(problems).toEqual([]);
  });

  it('wants a reason for every allow-list entry and no stale entries', () => {
    const problems = run(
      { 'node_modules/a': { version: '1.0.0' } },
      {
        allow: [
          { package: 'a', reason: ' ' },
          { package: 'gone', reason: 'was here' },
        ],
      },
    );
    expect(problems).toEqual([
      'allow-list: a has no reason',
      'allow-list: gone is no longer installed',
    ]);
  });
});
