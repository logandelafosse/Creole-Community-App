import { setUiLanguage, t } from '@kv/localization';
import { act } from '@testing-library/react-native';
import { Slot } from 'expo-router';
import { renderRouter, screen } from 'expo-router/testing-library';
import { Text } from 'react-native';

import TabsLayout from '../app/(app)/(tabs)/_layout';
import { ErrorBoundary } from '../app/_layout';
import { TabsFromConfig } from '@/navigation/TabsFromConfig';
import { SECTIONS } from '@/navigation/tabs';

const routes = Object.fromEntries(
  SECTIONS.map((s) => [`(tabs)/${s}`, () => <Text>{s} screen</Text>]),
);

// The screens here render plain text, so every button on screen but the
// settings button is a tab.
function tabLabels() {
  return screen
    .getAllByRole('button')
    .map((t) => t.props.accessibilityLabel)
    .filter((label) => !String(label).startsWith('Settings'));
}

describe('tab bar', () => {
  test('shows the tabs from the config, in order, and gives Events no tab', async () => {
    await renderRouter({ '(tabs)/_layout': TabsLayout, ...routes }, { initialUrl: '/home' });
    expect(tabLabels()).toEqual(['Home', 'News', 'Community', 'Library', 'Messages']);
  });

  test('each tab button has an id for device tests', async () => {
    await renderRouter({ '(tabs)/_layout': TabsLayout, ...routes }, { initialUrl: '/home' });
    expect(screen.getByTestId('tab-community').props.accessibilityLabel).toBe('Community');
  });

  test('a different config gives a different tab bar, with no screen touched', async () => {
    const Layout = () => (
      <TabsFromConfig
        tabs={[
          { name: 'home', title: 'tabs.home', icon: 'home-outline' },
          { name: 'events', title: 'screens.events.title', icon: 'calendar-outline' },
        ]}
      />
    );
    await renderRouter({ '(tabs)/_layout': Layout, ...routes }, { initialUrl: '/home' });
    expect(tabLabels()).toEqual(['Home', 'Events']);
  });

  test('the Messages tab shows the unread total and says it', async () => {
    const Layout = () => (
      <TabsFromConfig
        tabs={[
          { name: 'home', title: 'tabs.home', icon: 'home-outline' },
          { name: 'messages', title: 'tabs.messages', icon: 'chatbubbles-outline' },
        ]}
        badges={{ messages: 3 }}
      />
    );
    await renderRouter({ '(tabs)/_layout': Layout, ...routes }, { initialUrl: '/home' });
    expect(tabLabels()).toEqual(['Home', 'Messages, 3 unread']);
    expect(screen.getByText('3')).toBeTruthy();
  });
});

test('every tab has a settings button, so the language is two taps away', async () => {
  await renderRouter({ '(tabs)/_layout': TabsLayout, ...routes }, { initialUrl: '/news' });
  expect(screen.getByRole('button', { name: 'Settings' })).toBeTruthy();
});

test('every tab has the design header: the app name and the language switch', async () => {
  await renderRouter({ '(tabs)/_layout': TabsLayout, ...routes }, { initialUrl: '/home' });
  expect(screen.getByRole('header', { name: t('app.name') })).toBeTruthy();
  expect(screen.getByLabelText(t('language.label'))).toBeTruthy();
  expect(screen.getByRole('radio', { name: 'English' })).toBeChecked();
});

describe('UI language', () => {
  afterEach(() => act(() => setUiLanguage('en')));

  test('switching to Kouri-Vini relabels the tab bar at once, with the marker', async () => {
    await renderRouter({ '(tabs)/_layout': TabsLayout, ...routes }, { initialUrl: '/home' });
    await act(() => setUiLanguage('lou'));
    const note = t('term.unchecked');
    expect(tabLabels()).toEqual(
      ['Home', 'News', 'Community', 'Library', 'Messages'].map((name) => `${name}. ${note}`),
    );
    expect(screen.getByText('home screen')).toBeTruthy();
  });
});

describe('root error boundary', () => {
  function Boom(): never {
    throw new Error('render failed');
  }

  test('a thrown render error shows the error screen with a retry button', async () => {
    jest.spyOn(console, 'error').mockImplementation(() => {});
    await renderRouter(
      { _layout: { default: () => <Slot />, ErrorBoundary }, index: Boom },
      { initialUrl: '/' },
    );
    expect(screen.getByRole('alert')).toHaveTextContent('Something went wrong');
    expect(screen.getByRole('button', { name: 'Try again' })).toBeTruthy();
  });
});
