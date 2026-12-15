// A key listed in checked.json shows that language's own text and no marker.
// Fixture text is a made-up placeholder, never real French or Kouri-Vini.
// jest.mock below is hoisted above this import.
import { isMarked, setUiLanguage, t } from '../index';

jest.mock('@kv/catalogs', () => {
  const actual = jest.requireActual('@kv/catalogs');
  const lou = { tabs: { home: 'xx-lou-home' }, screens: { news: { title: 'xx-lou-news' } } };
  return {
    ...actual,
    lou,
    catalogs: { ...actual.catalogs, lou },
    checked: { lou: ['tabs.home'] },
  };
});

afterEach(() => setUiLanguage('en'));

test('a checked key shows its own text with no marker', () => {
  setUiLanguage('lou');
  expect(t('tabs.home')).toBe('xx-lou-home');
  expect(isMarked('tabs.home')).toBe(false);
});

test('an unchecked key shows English, even when the catalog has text for it', () => {
  setUiLanguage('lou');
  expect(t('screens.news.title')).toBe('News');
  expect(isMarked('screens.news.title')).toBe(true);
});

test('a checked key with no text falls back to English', () => {
  setUiLanguage('fr');
  expect(t('tabs.home')).toBe('Home');
  expect(isMarked('tabs.home')).toBe(true);
});
