// UI string catalogs. English is the source and the only language with strings.
// fr, lou and es stay empty until a qualified speaker adds checked strings; agents
// never write them. checked.json lists the keys whose fr/lou/es text is checked.
import checkedJson from '../checked.json';
import en from '../en.json';
import esJson from '../es.json';
import frJson from '../fr.json';
import louJson from '../lou.json';

/** Languages the UI offers. */
export const UI_LANGUAGES = ['en', 'fr', 'lou', 'es'] as const;
export type UiLanguage = (typeof UI_LANGUAGES)[number];

/** A catalog in the shape of English, with any key missing. */
export type Catalog = DeepPartial<typeof en>;
type DeepPartial<T> = { [K in keyof T]?: T[K] extends string ? string : DeepPartial<T[K]> };

export { en };
export const fr: Catalog = frJson;
export const lou: Catalog = louJson;
export const es: Catalog = esJson;

/** Keys whose fr, lou and es text has been checked, per language. */
export type Checked = Partial<Record<Exclude<UiLanguage, 'en'>, string[]>>;
export const checked: Checked = checkedJson;

export const catalogs: Record<UiLanguage, Catalog> = { en, fr, lou, es };
