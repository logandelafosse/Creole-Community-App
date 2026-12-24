import { setUiLanguage, t } from '@kv/localization';
import { PortalHost } from '@kv/ui/native';
import { act, fireEvent } from '@testing-library/react-native';
import { Slot } from 'expo-router';
import { renderRouter, screen } from 'expo-router/testing-library';
import { Dimensions, StyleSheet, Text } from 'react-native';
import { SafeAreaInsetsContext } from 'react-native-safe-area-context';

import { hostElements, smallTouchTargets } from '../../../tools/jest/a11y-helpers';

import TabsLayout from '../app/(app)/(tabs)/_layout';
import { ErrorBoundary } from '../app/_layout';
import { TabsFromConfig } from '@/navigation/TabsFromConfig';
import { SECTIONS, TAB_BAR } from '@/navigation/tabs';

const routes = Object.fromEntries(
  SECTIONS.map((s) => [`(tabs)/${s}`, () => <Text>{s} screen</Text>]),
);

// The screens here render plain text, so every button on screen but the
// header's language, notifications and settings buttons is a tab.
function tabLabels() {
  return screen
    .getAllByRole('button')
    .map((t) => t.props.accessibilityLabel)
    .filter((label) => !/^(Settings|Notifications|App language)/.test(String(label)));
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

  // #165: the gold pill is under 3:1 on the white bar, so the current tab also has an edge.
  test('only the current tab pill has an edge', async () => {
    await renderRouter({ '(tabs)/_layout': TabsLayout, ...routes }, { initialUrl: '/home' });
    // The tab bar draws each icon twice, one copy faded out for the current state.
    const shown = (id: string) =>
      screen
        .getAllByTestId(`tab-pill-${id}`)
        .find((pill) => {
          for (let node = pill.parent; node; node = node.parent) {
            const opacity = StyleSheet.flatten(node.props.style)?.opacity;
            if (opacity !== undefined) return opacity === 1;
          }
          return false;
        })!
        .props.className.split(/\s+/);
    expect(shown('home')).toEqual(expect.arrayContaining(['border', 'border-foreground']));
    expect(shown('news')).toContain('border');
    expect(shown('news')).toContain('border-transparent');
    expect(shown('news')).not.toContain('border-foreground');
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

// The bar's own height is fixed (49 points and the safe area); at a larger
// text size it grows so the tab names, which follow the text size, keep room:
// a 13-point name (about 17 a line) that wraps to two lines at scale s needs
// 17 * (2s - 1) more.
describe('tab bar at large text sizes', () => {
  const window = Dimensions.get('window');
  afterEach(() => act(() => Dimensions.set({ window, screen: window })));

  const barHeight = () => {
    const bar = hostElements(screen.toJSON() as never)
      .map((el) => StyleSheet.flatten(el.props.style as never) ?? {})
      .find((style: { borderTopLeftRadius?: number }) => style.borderTopLeftRadius === 28);
    return bar?.height;
  };

  const renderAt = async (fontScale: number, bottom = 0) => {
    await act(() => Dimensions.set({ window: { ...window, fontScale }, screen: window }));
    // A phone with a home indicator: the bar sits above a bottom safe area.
    const Layout = () => (
      <SafeAreaInsetsContext.Provider value={{ top: 0, right: 0, bottom, left: 0 }}>
        <TabsLayout />
      </SafeAreaInsetsContext.Provider>
    );
    await renderRouter({ '(tabs)/_layout': Layout, ...routes }, { initialUrl: '/home' });
  };

  // React Native's Jest setup starts at fontScale 2, so each test sets its own.
  test('keeps the default height at the normal text size', async () => {
    await renderAt(1);
    expect(barHeight()).toBe(49);
  });

  test('keeps the default height, safe area included, at the normal size', async () => {
    await renderAt(1, 34);
    expect(barHeight()).toBe(49 + 34);
  });

  test('grows enough for a name on two lines at twice the text size', async () => {
    await renderAt(2);
    expect(barHeight()).toBeGreaterThanOrEqual(49 + 51);
  });

  test('grows with the text size in between, above the safe area', async () => {
    // 17 * (2 * 1.3 - 1) = 27.2, rounded up.
    await renderAt(1.3, 34);
    expect(barHeight()).toBe(49 + 34 + 28);
  });
});

// Settings (and the language on it) is at most two taps from every main tab:
// the header's Settings button opens it in one (K94).
test.each(TAB_BAR.map((tab) => tab.name))('Settings is one tap from %s', async (name) => {
  await renderRouter(
    { '(tabs)/_layout': TabsLayout, ...routes, settings: () => <Text>Settings screen</Text> },
    { initialUrl: `/${name}` },
  );
  await fireEvent.press(screen.getByRole('button', { name: 'Settings' }));
  expect(await screen.findByText('Settings screen')).toBeTruthy();
});

test('every tab has the design header: the app name and one language button', async () => {
  await renderRouter({ '(tabs)/_layout': TabsLayout, ...routes }, { initialUrl: '/home' });
  expect(screen.getByRole('header', { name: t('app.name') })).toBeTruthy();
  // One pill, not four, so the name keeps its room on a 320pt screen.
  expect(screen.getByRole('button', { name: 'App language' })).toHaveTextContent('EN');
  expect(screen.queryAllByRole('radio')).toHaveLength(0);
});

describe('header language menu', () => {
  afterEach(() => act(() => setUiLanguage('en')));
  const Layout = () => (
    <>
      <TabsLayout />
      <PortalHost />
    </>
  );

  test('opens the four languages with the current one checked, and a choice closes it', async () => {
    await renderRouter({ '(tabs)/_layout': Layout, ...routes }, { initialUrl: '/home' });
    await fireEvent.press(screen.getByRole('button', { name: 'App language' }));
    expect(screen.getAllByRole('radio')).toHaveLength(4);
    expect(screen.getByRole('radio', { name: 'English' })).toBeChecked();
    const small = smallTouchTargets(screen.toJSON()).map((el) => el.props.accessibilityLabel);
    expect(
      small.filter((label) => /^(App language|English|French|Kouri|Spanish)/.test(label)),
    ).toEqual([]);

    await fireEvent.press(screen.getByRole('radio', { name: 'Spanish' }));
    expect(screen.queryAllByRole('radio')).toHaveLength(0);
    expect(screen.getByRole('button', { name: /^App language/ })).toHaveTextContent('ES');
  });

  test('Close shuts the menu without changing the language', async () => {
    await renderRouter({ '(tabs)/_layout': Layout, ...routes }, { initialUrl: '/home' });
    await fireEvent.press(screen.getByRole('button', { name: 'App language' }));
    await fireEvent.press(screen.getByRole('button', { name: 'Close' }));
    expect(screen.queryAllByRole('radio')).toHaveLength(0);
    expect(screen.getByRole('button', { name: 'App language' })).toHaveTextContent('EN');
  });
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
