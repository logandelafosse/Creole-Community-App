import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { Text } from 'react-native';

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
import { LanguageSwitch, MARK, ShownText, Term } from '../../native';

// checked.json is empty, so every key in fr or lou shows English with the marker.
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

  test.each<UiLanguage>(['lou', 'fr'])(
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
  test('the compact header form shows codes, named by the full language name', async () => {
    await render(<LanguageSwitch compact />);
    expect(screen.getAllByRole('radio')).toHaveLength(3);
    expect(screen.getByRole('radio', { name: 'English' })).toHaveTextContent('EN');
    expect(screen.getByRole('radio', { name: 'Kouri-Vini' })).toHaveTextContent('KV');
    await fireEvent.press(screen.getByRole('radio', { name: 'French' }));
    expect(uiLanguage()).toBe('fr');
    await act(() => setUiLanguage('en'));
  });

  test('offers English, French and Kouri-Vini, with the current one checked', async () => {
    await render(<LanguageSwitch />);
    const radios = screen.getAllByRole('radio');
    expect(radios).toHaveLength(3);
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
    // Three labels above plus the three language names.
    expect(screen.getAllByTestId('term-marker', HIDDEN)).toHaveLength(6);
    expect(screen.getByRole('radio', { name: `Kouri-Vini. ${unchecked}` })).toBeChecked();

    await fireEvent.press(screen.getByRole('radio', { name: `English. ${unchecked}` }));
    expect(screen.queryAllByTestId('term-marker', HIDDEN)).toHaveLength(0);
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
