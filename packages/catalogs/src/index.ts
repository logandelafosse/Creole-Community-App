// UI string catalogs. English is the source and the only language with strings.
// fr and lou stay empty until a qualified speaker adds checked strings; agents
// never write them. checked.json lists the keys whose fr/lou text is checked.
import checkedJson from '../checked.json';
import en from '../en.json';
import frJson from '../fr.json';
import louJson from '../lou.json';

/** Languages the UI offers. */
export const UI_LANGUAGES = ['en', 'fr', 'lou'] as const;
export type UiLanguage = (typeof UI_LANGUAGES)[number];

/** A catalog in the shape of English, with any key missing. */
export type Catalog = DeepPartial<typeof en>;
type DeepPartial<T> = { [K in keyof T]?: T[K] extends string ? string : DeepPartial<T[K]> };

export { en };
export const fr: Catalog = frJson;
export const lou: Catalog = louJson;

/** Keys whose fr and lou text has been checked, per language. */
export type Checked = Partial<Record<Exclude<UiLanguage, 'en'>, string[]>>;
export const checked: Checked = checkedJson;

export const catalogs: Record<UiLanguage, Catalog> = { en, fr, lou };
