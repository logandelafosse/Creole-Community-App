import { Pressable, View } from 'react-native';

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
  className?: string;
};

/** English, French and Kouri-Vini. A choice applies at once, without a restart. */
export function LanguageSwitch({ onChange, className }: LanguageSwitchProps) {
  const current = useUiLanguage();
  return (
    <View
      accessibilityRole="radiogroup"
      accessibilityLabel={t('language.label')}
      className={className}
    >
      {UI_LANGUAGES.map((lang) => {
        const selected = lang === current;
        return (
          <Pressable
            key={lang}
            accessibilityRole="radio"
            accessibilityLabel={shownLabel({ k: `language.${lang}` })}
            accessibilityState={{ checked: selected }}
            onPress={() => {
              setUiLanguage(lang);
              onChange?.(lang);
            }}
            className={
              'mb-2 min-h-11 flex-row items-center rounded-lg border px-4 py-2.5 ' +
              (selected
                ? 'border-primary bg-muted dark:border-primary-dark dark:bg-muted-dark'
                : 'border-border bg-background dark:border-border-dark dark:bg-background-dark')
            }
          >
            <Term
              k={`language.${lang}`}
              className="text-foreground dark:text-foreground-dark text-base font-medium"
            />
          </Pressable>
        );
      })}
    </View>
  );
}
