import type { UiLanguage } from '@kv/catalogs';

export type DateStyle = 'date' | 'dateTime' | 'time' | 'monthDay';

const OPTIONS: Record<DateStyle, Intl.DateTimeFormatOptions> = {
  date: { year: 'numeric', month: 'long', day: 'numeric' },
  dateTime: { year: 'numeric', month: 'long', day: 'numeric', hour: 'numeric', minute: '2-digit' },
  time: { hour: 'numeric', minute: '2-digit' },
  monthDay: { month: 'long', day: 'numeric' },
};

// No phone offers a Kouri-Vini locale, so lou dates use French patterns, then English.
const CHAIN: Record<UiLanguage, string[]> = {
  en: ['en'],
  fr: ['fr', 'en'],
  lou: ['lou', 'fr', 'en'],
  es: ['es', 'en'],
};

/** The first locale in the chain that the JavaScript engine can format. */
export function dateLocale(lang: UiLanguage): string {
  const chain = CHAIN[lang];
  const [first] = Intl.DateTimeFormat.supportedLocalesOf(chain);
  return first ?? 'en';
}

/** A date as readers of `lang` expect it. `timeZone` defaults to the device's. */
export function formatDateIn(
  lang: UiLanguage,
  date: Date,
  style: DateStyle,
  timeZone?: string,
): string {
  const options = timeZone ? { ...OPTIONS[style], timeZone } : OPTIONS[style];
  return new Intl.DateTimeFormat(dateLocale(lang), options).format(date);
}

const monthsByLanguage = new Map<UiLanguage, readonly string[]>();

/** The twelve month names, January first, as the device's locale data gives them. */
export function monthNamesIn(lang: UiLanguage): readonly string[] {
  const known = monthsByLanguage.get(lang);
  if (known) return known;
  const format = new Intl.DateTimeFormat(dateLocale(lang), { month: 'long' });
  // Local noon mid-month, so no time zone moves a date into another month.
  const names = Array.from({ length: 12 }, (_, month) =>
    format.format(new Date(2000, month, 15, 12)),
  );
  monthsByLanguage.set(lang, names);
  return names;
}

const plain = (text: string) =>
  text
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\.$/, '')
    .trim();

/**
 * The month (1 to 12) someone typed: a number, a name, or enough of a name to
 * mean one month, in `lang` or in English. Null when it is none or several.
 */
export function readMonthIn(lang: UiLanguage, text: string): number | null {
  const typed = plain(text.trim());
  if (typed === '') return null;
  if (/^\d+$/.test(typed)) {
    const month = Number(typed);
    return typed.length <= 2 && month >= 1 && month <= 12 ? month : null;
  }
  for (const language of [lang, 'en'] as const) {
    const names = monthNamesIn(language).map(plain);
    const exact = names.indexOf(typed);
    if (exact >= 0) return exact + 1;
    const matches = names.flatMap((name, i) => (name.startsWith(typed) ? [i + 1] : []));
    if (matches.length > 0) return matches.length === 1 ? (matches[0] ?? null) : null;
  }
  return null;
}
