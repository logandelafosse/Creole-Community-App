import { Platform, Pressable, Text, View } from 'react-native';

import {
  setUiLanguage,
  shownLabel,
  shownText,
  t,
  term,
  UI_LANGUAGES,
  useUiLanguage,
  type UiLanguage,
} from '../index';
import { Term } from './Term';

export type LanguageSwitchProps = {
  /** Called after the language changes, for example to save it to the account. */
  onChange?: (lang: UiLanguage) => void;
  /** On a white card or sheet: the other languages are lavender, without a shadow. */
  onCard?: boolean;
  className?: string;
};

// Short codes for the header button, from the approved design. They are codes,
// not words, so they stay the same in every UI language.
const CODES: Record<UiLanguage, string> = { en: 'EN', fr: 'FR', lou: 'KV', es: 'ES' };

// The same soft shadow as @kv/ui's softShadow. Two L0 packages can't import
// each other, so it is repeated here (docs/design/README.md).
const shadow = { boxShadow: '0px 6px 18px rgba(27, 36, 68, 0.10)' } as const;

// Two pills a row, so each name gets about half the width and never breaks
// mid-word on a 320pt screen.
const ROWS = [UI_LANGUAGES.slice(0, 2), UI_LANGUAGES.slice(2)];

/**
 * English, French, Kouri-Vini and Spanish as four pills, two a row, with the
 * current one gold. A choice applies at once, without a restart.
 */
export function LanguageSwitch({ onChange, onCard = false, className }: LanguageSwitchProps) {
  const current = useUiLanguage();
  const pick = (lang: UiLanguage) => {
    setUiLanguage(lang);
    onChange?.(lang);
  };
  return (
    <View
      accessibilityRole="radiogroup"
      accessibilityLabel={t('language.label')}
      className={'gap-2 ' + (className ?? '')}
    >
      {ROWS.map((row) => (
        <View key={row.join()} testID="language-row" className="flex-row gap-2">
          {row.map((lang) => {
            const selected = lang === current;
            return (
              <Pressable
                key={lang}
                accessibilityRole="radio"
                accessibilityLabel={shownLabel({ k: `language.${lang}` })}
                // aria-checked: the web reads it; React Native turns it into the state.
                aria-checked={selected}
                onPress={() => pick(lang)}
                className={
                  'min-h-button flex-1 items-center justify-center rounded-full border px-1 py-2 active:scale-[0.97] ' +
                  // The gold fill is under 3:1 on a card or the sand ground, so the chosen
                  // language also gets an edge (#165). The others keep a clear one.
                  (selected
                    ? 'border-foreground bg-accent dark:border-accent-dark dark:bg-accent-dark'
                    : onCard
                      ? 'bg-muted dark:bg-muted-dark border-transparent'
                      : 'bg-card dark:bg-card-dark border-transparent')
                }
                style={selected || onCard ? undefined : shadow}
              >
                <Term
                  k={`language.${lang}`}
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
      ))}
    </View>
  );
}

/**
 * The header's language control: one white pill with the current language's
 * code. It opens a menu with the full switch, so the app's name keeps its room.
 */
export function LanguageButton({ onPress }: { onPress: () => void }) {
  const current = useUiLanguage();
  const language = { k: `language.${current}` } as const;
  const name = shownLabel(term('language.label'));
  return (
    <Pressable
      accessibilityRole="button"
      // react-native-web drops accessibilityValue, so on the web the name says the language (#166).
      accessibilityLabel={Platform.OS === 'web' ? `${name}, ${shownText(language)}` : name}
      accessibilityValue={{ text: shownLabel(language) }}
      onPress={onPress}
      className="bg-card active:bg-muted dark:bg-card-dark dark:active:bg-muted-dark min-h-11 min-w-11 items-center justify-center rounded-full px-3"
      style={shadow}
    >
      <Text className="font-body-bold text-caption text-foreground dark:text-foreground-dark">
        {CODES[current]}
      </Text>
    </Pressable>
  );
}
