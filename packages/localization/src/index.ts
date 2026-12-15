// Localization: platform-neutral entry (API client, hooks, types). No react-native imports here.
//
// English is the only language with strings. Other languages fall back to English
// key by key; K25 adds the marker that shows when a label has no checked term.
import { catalogs, en, type UiLanguage } from '@kv/catalogs';
import { createInstance } from 'i18next';

import { formatDateIn, type DateStyle } from './format';

export { UI_LANGUAGES, type UiLanguage } from '@kv/catalogs';

type Leaves<T, P extends string = ''> = {
  [K in keyof T & string]: T[K] extends string ? `${P}${K}` : Leaves<T[K], `${P}${K}.`>;
}[keyof T & string];

/** Every key in the English catalog, as a dotted path. A key that is not there fails tsc. */
export type TKey = Leaves<typeof en>;

/** Values for `{{name}}` placeholders in a string. */
export type TParams = Record<string, string | number>;

const i18n = createInstance();
void i18n.init({
  resources: Object.fromEntries(
    Object.entries(catalogs).map(([lang, catalog]) => [lang, { translation: catalog }]),
  ),
  lng: 'en',
  fallbackLng: 'en',
  supportedLngs: ['en', 'fr', 'lou'],
  initAsync: false,
  nsSeparator: false,
  // React escapes text itself; escaping here would show "&amp;".
  interpolation: { escapeValue: false },
  returnNull: false,
  returnEmptyString: false,
});

/** The language labels and dates are shown in. Always English until K25 adds the switch. */
export function uiLanguage(): UiLanguage {
  return i18n.language as UiLanguage;
}

/** The text for a catalog key, with `{{name}}` placeholders filled from params. */
export function t(key: TKey, params?: TParams): string {
  return i18n.t(key, params ?? {});
}

/**
 * The text for a Result code (`errors.<code>`). Codes come from servers and can be
 * new to this build, so an unknown code shows the generic message.
 */
export function errorText(code: string, params?: TParams): string {
  const key = `errors.${code}`;
  return i18n.exists(key) ? i18n.t(key, params ?? {}) : t('errors.unknown');
}

/**
 * A date in the UI language. `lang` and `timeZone` default to the UI language and the
 * device's zone; tests pass them so the output does not depend on where they run.
 */
export function formatDate(
  date: Date,
  style: DateStyle = 'date',
  lang: UiLanguage = uiLanguage(),
  timeZone?: string,
): string {
  return formatDateIn(lang, date, style, timeZone);
}

export { dateLocale, type DateStyle } from './format';
