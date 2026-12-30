// The root layout itself draws the dev version's mark, over the screens and
// under sheets (PortalHost).
import { t } from '@kv/localization';
import Constants from 'expo-constants';
import { renderRouter, screen } from 'expo-router/testing-library';
import { Text } from 'react-native';

import { makeConfig } from '../app.config';
import RootLayout from '../app/_layout';

jest.mock('@/fonts', () => ({ useAppFonts: () => true }));
jest.mock('@/gate/appGate', () => ({ appGate: { start: () => undefined } }));
jest.mock('@/components/SystemBars', () => ({ SystemBars: () => null }));
const mockScreenOpened = jest.fn();
jest.mock('@/reporting', () => ({
  startReporting: () => undefined,
  screenOpened: (...args: unknown[]) => mockScreenOpened(...args),
}));
jest.mock('@/session', () => ({ getClient: () => null }));
jest.mock('@kv/ui/native', () => {
  const { Text: MockText } = jest.requireActual<typeof import('react-native')>('react-native');
  return {
    ...jest.requireActual('@kv/ui/native'),
    PortalHost: () => <MockText>sheets go here</MockText>,
  };
});

const config = Constants.expoConfig as { extra?: Record<string, unknown> };
const extraBefore = config.extra;
afterEach(() => {
  config.extra = extraBefore;
});

async function open(variant: 'development' | 'production') {
  config.extra = { ...extraBefore, ...makeConfig(variant).extra };
  await renderRouter(
    { _layout: RootLayout, index: () => <Text>a screen</Text> },
    { initialUrl: '/' },
  );
  return JSON.stringify(screen.toJSON());
}

test('on dev, the mark is after the screens and before the sheets', async () => {
  const tree = await open('development');
  const at = (text: string) => tree.indexOf(text);
  expect(at('a screen')).toBeGreaterThan(-1);
  expect(at(t('app.dev.label'))).toBeGreaterThan(at('a screen'));
  expect(at('sheets go here')).toBeGreaterThan(at(t('app.dev.label')));
});

test('in the version members use there is no mark', async () => {
  const tree = await open('production');
  expect(tree).toContain('a screen');
  expect(tree).not.toContain(t('app.dev.label'));
});

test('each screen that opens is timed', async () => {
  mockScreenOpened.mockClear();
  await open('production');
  expect(mockScreenOpened).toHaveBeenCalledWith('');
});
