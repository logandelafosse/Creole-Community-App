import { Pressable, Text, View } from 'react-native';

import {
  setUiLanguage,
  shownLabel,
  t,
  UI_LANGUAGES,
  useUiLanguage,
  type UiLanguage,
} from '../index';
import { Term } from './Term';

export type LanguageSwitchProps = {
  /** Called after the language changes, for example to save it to the account. */
  onChange?: (lang: UiLanguage) => void;
  /** The small header form: a white pill of short codes. */
  compact?: boolean;
  className?: string;
};

// Short codes for the header switch, from the approved design. They are codes,
// not words, so they stay the same in every UI language.
const CODES: Record<UiLanguage, string> = { en: 'EN', fr: 'FR', lou: 'KV' };

// The same soft shadow as @kv/ui's softShadow. Two L0 packages can't import
// each other, so it is repeated here (docs/design/README.md).
const shadow = { boxShadow: '0px 6px 18px rgba(74, 54, 20, 0.10)' } as const;

/**
 * English, French and Kouri-Vini. A choice applies at once, without a restart.
 * The full form is three equal pills with the current one gold; the compact
 * form is the header's EN, FR, KV pill with the current one ink.
 */
export function LanguageSwitch({ onChange, compact = false, className }: LanguageSwitchProps) {
  const current = useUiLanguage();
  const pick = (lang: UiLanguage) => {
    setUiLanguage(lang);
    onChange?.(lang);
  };
  return (
    <View
      accessibilityRole="radiogroup"
      accessibilityLabel={t('language.label')}
      className={
        (compact
          ? 'bg-card dark:bg-card-dark flex-row overflow-hidden rounded-full '
          : 'flex-row gap-2 ') + (className ?? '')
      }
      style={compact ? shadow : undefined}
    >
      {UI_LANGUAGES.map((lang) => {
        const selected = lang === current;
        const label = shownLabel({ k: `language.${lang}` });
        if (compact) {
          return (
            <Pressable
              key={lang}
              accessibilityRole="radio"
              accessibilityLabel={label}
              accessibilityState={{ checked: selected }}
              onPress={() => pick(lang)}
              className={
                'h-11 w-11 items-center justify-center rounded-full ' +
                (selected ? 'bg-selected dark:bg-selected-dark' : '')
              }
            >
              <Text
                className={
                  'font-body-bold text-caption ' +
                  (selected
                    ? 'text-selected-foreground dark:text-selected-foreground-dark'
                    : 'text-foreground dark:text-foreground-dark')
                }
              >
                {CODES[lang]}
              </Text>
            </Pressable>
          );
        }
        return (
          <Pressable
            key={lang}
            accessibilityRole="radio"
            accessibilityLabel={label}
            accessibilityState={{ checked: selected }}
            onPress={() => pick(lang)}
            className={
              'min-h-button flex-1 items-center justify-center rounded-full px-1 py-2 active:scale-[0.97] ' +
              (selected ? 'bg-accent dark:bg-accent-dark' : 'bg-card dark:bg-card-dark')
            }
            style={selected ? undefined : shadow}
          >
            <Term
              k={`language.${lang}`}
              numberOfLines={2}
              className={
                'font-body-bold text-label text-center ' +
                (selected
                  ? 'text-accent-foreground dark:text-accent-foreground-dark'
                  : 'text-foreground dark:text-foreground-dark')
              }
            />
          </Pressable>
        );
      })}
    </View>
  );
}
