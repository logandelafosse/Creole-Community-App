// Localization: platform-neutral entry (API client, hooks, types). No react-native imports here.
//
// English is the source. When the UI language is fr, lou or es, a key shows its own text
// only if checked.json lists it for that language; otherwise it shows the English text,
// and <Term> adds a marker that says no checked term exists yet. Screens never decide this.
import { catalogs, checked, en, UI_LANGUAGES, type UiLanguage } from '@kv/catalogs';
import { createInstance } from 'i18next';
import { useSyncExternalStore } from 'react';

import { formatDateIn, monthNamesIn, readMonthIn, type DateStyle } from './format';
import { makeRenderMessage, type RenderMessage } from './render';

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
  supportedLngs: [...UI_LANGUAGES],
  initAsync: false,
  nsSeparator: false,
  // React escapes text itself; escaping here would show "&amp;".
  interpolation: { escapeValue: false },
  returnNull: false,
  returnEmptyString: false,
});

// ── UI language ──────────────────────────────────────────────────────────────

let current: UiLanguage = 'en';
const listeners = new Set<() => void>();

/** Where the device keeps the chosen language until the account saves it. */
export type LanguageStore = {
  load(): Promise<string | null>;
  save(lang: UiLanguage): Promise<void>;
};
let store: LanguageStore | null = null;

export function isUiLanguage(value: unknown): value is UiLanguage {
  return typeof value === 'string' && (UI_LANGUAGES as readonly string[]).includes(value);
}

/** The language labels and dates are shown in. */
export function uiLanguage(): UiLanguage {
  return current;
}

function apply(lang: UiLanguage) {
  if (lang === current) return;
  current = lang;
  for (const listener of listeners) listener();
}

/** Switch the UI language. Every <Term> and useUiLanguage() caller re-renders at once. */
export function setUiLanguage(lang: UiLanguage): void {
  if (!isUiLanguage(lang)) return;
  apply(lang);
  // The choice applies even if the device can't save it; it is only lost on restart.
  store?.save(lang).catch(() => undefined);
}

/** Use `next` to save the choice on the device, and apply the choice saved there. */
export async function restoreUiLanguage(next: LanguageStore): Promise<UiLanguage> {
  store = next;
  try {
    const saved = await next.load();
    if (isUiLanguage(saved)) apply(saved);
  } catch {
    // A store that can't be read leaves the current language in place.
  }
  return current;
}

export function subscribeUiLanguage(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** The UI language; the calling component re-renders when it changes. */
export function useUiLanguage(): UiLanguage {
  return useSyncExternalStore(subscribeUiLanguage, uiLanguage, uiLanguage);
}

// ── Text ─────────────────────────────────────────────────────────────────────

/** True when `key` shows English in place of a checked term in `lang`. */
export function isMarked(key: TKey, lang: UiLanguage = current): boolean {
  if (lang === 'en') return false;
  return !(checked[lang] ?? []).includes(key);
}

/**
 * The text for a catalog key, with `{{name}}` placeholders filled from params. A key
 * with no checked term in the UI language gives the English text. Shown text that can
 * carry a marker uses <Term> or term() instead.
 */
export function t(key: TKey, params?: TParams): string {
  return i18n.t(key, { ...params, lng: isMarked(key) ? 'en' : current });
}

/**
 * The text for a Result code (`errors.<code>`). Codes come from servers and can be
 * new to this build, so an unknown code shows the generic message.
 */
export function errorText(code: string, params?: TParams): string {
  const key = `errors.${code}`;
  return i18n.exists(key, { lng: 'en' }) ? t(key as TKey, params) : t('errors.unknown');
}

/** A catalog key to show, for kit props that render text: `title={term('feed.empty.title')}`. */
export type TermRef = { readonly k: TKey; readonly params?: TParams };

export function term(k: TKey, params?: TParams): TermRef {
  return params ? { k, params } : { k };
}

/** Text a kit component shows: a catalog key, or text already made from data. */
export type Shown = string | TermRef;

export function shownText(value: Shown): string {
  return typeof value === 'string' ? value : t(value.k, value.params);
}

export function shownMarked(value: Shown): boolean {
  return typeof value !== 'string' && isMarked(value.k);
}

/** What a screen reader says for shown text, including the marker's meaning. */
export function shownLabel(value: Shown): string {
  const text = shownText(value);
  return shownMarked(value) ? `${text}. ${t('term.unchecked')}` : text;
}

// ── Dates ────────────────────────────────────────────────────────────────────

/**
 * A date in the UI language. `lang` and `timeZone` default to the UI language and the
 * device's zone; tests pass them so the output does not depend on where they run.
 */
export function formatDate(
  date: Date,
  style: DateStyle = 'date',
  lang: UiLanguage = current,
  timeZone?: string,
): string {
  return formatDateIn(lang, date, style, timeZone);
}

/** The twelve month names in the UI language, January first. */
export function monthNames(lang: UiLanguage = current): readonly string[] {
  return monthNamesIn(lang);
}

/** The month (1 to 12) typed as a number or a name, in full or in part; null when unclear. */
export function readMonth(text: string, lang: UiLanguage = current): number | null {
  return readMonthIn(lang, text);
}

export { dateLocale, type DateStyle } from './format';

// ── Push text ────────────────────────────────────────────────────────────────

/**
 * A notification's push title and body in `lang` (checked text only, else
 * English); null for a type with no push text. send-push uses the same file.
 */
export const renderMessage: RenderMessage = makeRenderMessage(catalogs, checked);

export { PUSH_TYPES, type PushParams, type PushText, type RenderMessage } from './render';
