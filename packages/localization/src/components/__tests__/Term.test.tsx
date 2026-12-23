import { act, fireEvent, render, screen, within } from '@testing-library/react-native';
import { Platform, Text } from 'react-native';

import {
  restoreUiLanguage,
  setUiLanguage,
  shownLabel,
  t,
  term,
  uiLanguage,
  type LanguageStore,
  type UiLanguage,
} from '../../index';
import { LanguageButton, LanguageSwitch, MARK, ShownText, Term } from '../../native';

// checked.json is empty, so every key in fr, lou or es shows English with the marker.
afterEach(() => act(() => setUiLanguage('en')));

function Labels() {
  return (
    <>
      <Term k="tabs.home" />
      <Term k="screens.settings.title" />
      <Text>
        <ShownText value={term('app.error.retry')} />
      </Text>
    </>
  );
}

const unchecked = t('term.unchecked');
// The marker is hidden from screen readers (the label says it), so queries must include it.
const HIDDEN = { includeHiddenElements: true };

describe('Term', () => {
  test('with en selected, no marker shows', async () => {
    await render(<Labels />);
    expect(screen.queryAllByTestId('term-marker', HIDDEN)).toHaveLength(0);
    expect(screen.getByText('Home')).toBeTruthy();
  });

  test.each<UiLanguage>(['lou', 'fr', 'es'])(
    'with %s selected, every label shows English with the marker',
    async (lang) => {
      setUiLanguage(lang);
      await render(<Labels />);
      expect(screen.getAllByTestId('term-marker', HIDDEN)).toHaveLength(3);
      for (const marker of screen.getAllByTestId('term-marker', HIDDEN)) {
        expect(marker).toHaveTextContent(MARK);
      }
      expect(screen.getByText(/^Home/)).toBeTruthy();
    },
  );

  test('the marker has a label that says no checked term exists yet', async () => {
    setUiLanguage('lou');
    await render(<Term k="tabs.home" />);
    expect(screen.getByLabelText(`Home. ${unchecked}`)).toBeTruthy();
    expect(shownLabel(term('tabs.home'))).toBe(`Home. ${unchecked}`);
  });

  test('data strings never get the marker', async () => {
    setUiLanguage('lou');
    await render(
      <Text>
        <ShownText value="Ada Lovelace" />
      </Text>,
    );
    expect(screen.queryAllByTestId('term-marker', HIDDEN)).toHaveLength(0);
  });
});

describe('LanguageSwitch', () => {
  test('the header button shows the current code and is named by the language', async () => {
    const onPress = jest.fn();
    await render(<LanguageButton onPress={onPress} />);
    const button = screen.getByRole('button', { name: 'App language' });
    expect(button).toHaveTextContent('EN');
    expect(button).toHaveAccessibilityValue({ text: 'English' });
    await act(() => setUiLanguage('es'));
    expect(button).toHaveTextContent('ES');
    await fireEvent.press(button);
    expect(onPress).toHaveBeenCalled();
  });

  // #166: react-native-web drops accessibilityValue, so the name carries the language.
  test('on the web the button name includes the current language', async () => {
    const os = jest.replaceProperty(Platform, 'OS', 'web');
    try {
      await render(<LanguageButton onPress={jest.fn()} />);
      expect(screen.getByRole('button', { name: 'App language, English' })).toBeTruthy();
      await act(() => setUiLanguage('es'));
      expect(screen.getByRole('button', { name: /^App language\..*, Spanish$/ })).toBeTruthy();
    } finally {
      os.restore();
    }
  });

  test('the full form puts two languages a row, so names never break mid-word', async () => {
    await render(<LanguageSwitch />);
    const rows = screen.getAllByTestId('language-row');
    expect(rows.map((row) => within(row).getAllByRole('radio').length)).toEqual([2, 2]);
  });

  // #165: the gold pill is under 3:1 on a card or the sand ground, so it also has an edge.
  test('the chosen language has an edge and a bold name; the others have a clear edge', async () => {
    await render(<LanguageSwitch />);
    const chosen = screen.getByRole('radio', { name: 'English' });
    const other = screen.getByRole('radio', { name: 'Spanish' });
    const classes = (node: { props: Record<string, unknown> }) =>
      String(node.props.className).split(/\s+/);
    expect(classes(chosen)).toEqual(expect.arrayContaining(['border', 'border-foreground']));
    expect(classes(other)).toEqual(expect.arrayContaining(['border', 'border-transparent']));
    expect(classes(other)).not.toContain('border-foreground');
    expect(within(chosen).getByText('English').props.className).toContain('font-body-bold');
  });

  test('on a card the other languages are lavender with no shadow; the chosen one stays gold', async () => {
    await render(<LanguageSwitch onCard />);
    const other = screen.getByRole('radio', { name: 'Spanish' });
    expect(String(other.props.className)).toContain('bg-muted dark:bg-muted-dark');
    expect(other.props.style).toBeUndefined();
    expect(String(screen.getByRole('radio', { name: 'English' }).props.className)).toContain(
      'bg-accent ',
    );
  });

  test('a long name wraps at large text sizes instead of being cut', async () => {
    const { toJSON } = await render(<LanguageSwitch />);
    expect(JSON.stringify(toJSON())).not.toMatch(/numberOfLines/);
  });

  // The switch gives its state only as aria-checked, which the web reads and
  // React Native turns into the checked state, so toBeChecked covers both.
  test('offers English, French, Kouri-Vini and Spanish, with the current one checked', async () => {
    await render(<LanguageSwitch />);
    const radios = screen.getAllByRole('radio');
    expect(radios).toHaveLength(4);
    expect(screen.getByRole('radio', { name: 'Spanish' })).not.toBeChecked();
    expect(screen.getByRole('radio', { name: 'English' })).toBeChecked();
    expect(screen.getByLabelText(t('language.label'))).toBeTruthy();
  });

  test('switching re-renders the current screen at once, without a reload', async () => {
    const onChange = jest.fn();
    await render(
      <>
        <Labels />
        <LanguageSwitch onChange={onChange} />
      </>,
    );
    expect(screen.queryAllByTestId('term-marker', HIDDEN)).toHaveLength(0);

    await fireEvent.press(screen.getByRole('radio', { name: 'Kouri-Vini' }));

    expect(uiLanguage()).toBe('lou');
    expect(onChange).toHaveBeenCalledWith('lou');
    // Three labels above plus the four language names.
    expect(screen.getAllByTestId('term-marker', HIDDEN)).toHaveLength(7);
    expect(screen.getByRole('radio', { name: `Kouri-Vini. ${unchecked}` })).toBeChecked();

    await fireEvent.press(screen.getByRole('radio', { name: `English. ${unchecked}` }));
    expect(screen.queryAllByTestId('term-marker', HIDDEN)).toHaveLength(0);
  });

  test('choosing Spanish shows English with the marker, as no Spanish text is checked', async () => {
    const onChange = jest.fn();
    await render(
      <>
        <Labels />
        <LanguageSwitch onChange={onChange} />
      </>,
    );
    await fireEvent.press(screen.getByRole('radio', { name: 'Spanish' }));

    expect(uiLanguage()).toBe('es');
    expect(onChange).toHaveBeenCalledWith('es');
    expect(screen.getByText(/^Home/)).toBeTruthy();
    expect(screen.getAllByTestId('term-marker', HIDDEN)).toHaveLength(7);
    expect(screen.getByRole('radio', { name: `Spanish. ${unchecked}` })).toBeChecked();
  });
});

describe('device language store', () => {
  type FakeStore = LanguageStore & { saved: string | null; save: jest.Mock };
  function fakeStore(saved: string | null): FakeStore {
    const store: FakeStore = {
      saved,
      load: async () => store.saved,
      save: jest.fn(async (lang: UiLanguage) => {
        store.saved = lang;
      }),
    };
    return store;
  }

  test('restores a saved choice and saves later changes', async () => {
    const store = fakeStore('fr');
    await expect(restoreUiLanguage(store)).resolves.toBe('fr');
    act(() => setUiLanguage('lou'));
    expect(store.save).toHaveBeenCalledWith('lou');
    expect(store.saved).toBe('lou');
  });

  test('saves and restores Spanish', async () => {
    const store = fakeStore(null);
    await restoreUiLanguage(store);
    act(() => setUiLanguage('es'));
    expect(store.saved).toBe('es');
    await act(() => setUiLanguage('en'));
    // Another launch with Spanish saved on the device.
    await expect(restoreUiLanguage(fakeStore('es'))).resolves.toBe('es');
  });

  test('ignores a saved value that is not a UI language', async () => {
    await expect(restoreUiLanguage(fakeStore('de'))).resolves.toBe('en');
  });

  test('a store that fails leaves the language usable', async () => {
    const store: LanguageStore = {
      load: () => Promise.reject(new Error('locked')),
      save: () => Promise.reject(new Error('locked')),
    };
    await expect(restoreUiLanguage(store)).resolves.toBe('en');
    act(() => setUiLanguage('fr'));
    expect(uiLanguage()).toBe('fr');
  });
});
