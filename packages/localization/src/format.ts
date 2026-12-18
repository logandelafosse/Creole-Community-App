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
