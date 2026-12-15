import { dateLocale, errorText, formatDate, t, uiLanguage, type TKey } from '../index';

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

  it('uses the UI language by default', () => {
    expect(formatDate(date, 'date', undefined, 'UTC')).toBe(formatDate(date, 'date', 'en', 'UTC'));
  });
});
