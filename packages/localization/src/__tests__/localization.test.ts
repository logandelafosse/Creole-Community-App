import { catalogs } from '@kv/catalogs';

import {
  dateLocale,
  errorText,
  formatDate,
  isUiLanguage,
  monthNames,
  readMonth,
  t,
  UI_LANGUAGES,
  uiLanguage,
  type TKey,
} from '../index';

describe('UI languages', () => {
  it('offers English, French, Kouri-Vini and Spanish', () => {
    expect([...UI_LANGUAGES]).toEqual(['en', 'fr', 'lou', 'es']);
    expect(isUiLanguage('es')).toBe(true);
    expect(isUiLanguage('de')).toBe(false);
  });

  it('ships an empty Spanish catalog, so Spanish shows English', () => {
    expect(catalogs.es).toEqual({});
  });
});

describe('t', () => {
  it('returns the English text for a key', () => {
    expect(t('tabs.home')).toBe('Home');
    expect(t('app.error.retry')).toBe('Try again');
  });

  it('only accepts keys from the English catalog', () => {
    // @ts-expect-error: not a key in en.json; tsc fails if this line ever type-checks.
    const missing: TKey = 'tabs.nowhere';
    expect(missing).toBe('tabs.nowhere');
  });

  it('starts in English', () => {
    expect(uiLanguage()).toBe('en');
  });
});

describe('errorText', () => {
  it('turns a Result code into its message', () => {
    expect(errorText('network')).toBe(t('errors.network'));
  });

  it('shows the generic message for a code this build does not know', () => {
    expect(errorText('brand_new_code')).toBe(t('errors.unknown'));
  });
});

describe('formatDate', () => {
  // Noon UTC, so the day is the same in the time zone the test passes.
  const date = new Date(Date.UTC(2026, 11, 15, 12, 0));

  it('formats English dates', () => {
    expect(formatDate(date, 'date', 'en', 'UTC')).toBe('December 15, 2026');
  });

  it('gives a readable date for lou, which no phone has a locale for', () => {
    expect(dateLocale('lou')).not.toBe('lou');
    const text = formatDate(date, 'date', 'lou', 'UTC');
    expect(text).toContain('2026');
    expect(text).toContain('15');
    expect(text).not.toMatch(/^\d+\/\d+\/\d+$/);
  });

  it('formats Spanish dates with a Spanish or English locale', () => {
    expect(['es', 'en']).toContain(dateLocale('es'));
    expect(formatDate(date, 'date', 'es', 'UTC')).toContain('2026');
  });

  it('uses the UI language by default', () => {
    expect(formatDate(date, 'date', undefined, 'UTC')).toBe(formatDate(date, 'date', 'en', 'UTC'));
  });
});

describe('months', () => {
  it('names the twelve months in order', () => {
    const names = monthNames('en');
    expect(names).toHaveLength(12);
    expect(names[0]).toBe('January');
    expect(names[11]).toBe('December');
  });

  it.each(UI_LANGUAGES)('gives twelve different names in %s and reads each back', (lang) => {
    const names = monthNames(lang);
    expect(new Set(names).size).toBe(12);
    names.forEach((name, i) => {
      expect(readMonth(name, lang)).toBe(i + 1);
      expect(readMonth(name.toUpperCase(), lang)).toBe(i + 1);
      // Without accents, as people type on a phone.
      expect(readMonth(name.normalize('NFD').replace(/[\u0300-\u036f]/g, ''), lang)).toBe(i + 1);
    });
  });

  it.each([
    ['10', 10],
    ['04', 4],
    [' oct ', 10],
    ['Sept.', 9],
    ['o', 10],
    ['May', 5],
  ])('reads %j as month %i', (text, month) => {
    expect(readMonth(text, 'en')).toBe(month);
  });

  it.each(['', ' ', '.', '0', '13', '100', '010', 'j', 'ma', 'ju', 'Octember', '1o', '-1'])(
    'does not guess from %j',
    (text) => {
      expect(readMonth(text, 'en')).toBeNull();
    },
  );

  it.each(UI_LANGUAGES)('reads English names in %s too', (lang) => {
    expect(readMonth('October', lang)).toBe(10);
  });
});
