import type { Client } from '@kv/kernel';
import { acceptRules, getRules, type AccessState, type Rules as RulesText } from '@kv/identity';
import { errorText, shownLabel, t, term, useUiLanguage } from '@kv/localization';
import { ShownText } from '@kv/localization/native';
import { Button, ErrorState, Text } from '@kv/ui/native';
import { useEffect, useState } from 'react';
import { ActivityIndicator, View } from 'react-native';

import { Placeholder } from '@/components/Placeholder';

const INTRO = term('screens.gate.rules.intro');
const UPDATED = term('screens.gate.rules.updated');
const IN_ENGLISH = term('screens.gate.rules.inEnglish');

type Props = {
  client: Client | null;
  /** True when a member is asked again after a new version was published. */
  again?: boolean;
  /**
   * The rules were accepted; the gate decides the next screen. Without it the
   * rules are only shown, as from Settings, with nothing to accept.
   */
  onDone?: (state: AccessState) => void;
};

/** The community rules, read and accepted before taking part (and again after each new version). */
export function Rules({ client, again = false, onDone }: Props) {
  const lang = useUiLanguage();
  // `newer`: published while an earlier text was on screen.
  const [rules, setRules] = useState<(RulesText & { newer: boolean }) | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // Bumped to read the rules again, e.g. after a newer version was published.
  const [reads, setReads] = useState(0);

  useEffect(() => {
    if (!client) return;
    let live = true;
    void getRules(client, lang).then((res) => {
      if (!live) return;
      if (!res.ok) return setError(res.code);
      setError(null);
      const { value } = res;
      setRules((old) => ({
        ...value,
        newer: old !== null && (old.newer || old.version !== value.version),
      }));
    });
    return () => {
      live = false;
    };
  }, [client, lang, reads]);

  async function accept() {
    if (!client || !rules || !onDone) return;
    setBusy(true);
    setError(null);
    const res = await acceptRules(client, rules.version);
    setBusy(false);
    if (res.ok) return onDone(res.value);
    setError(res.code);
    if (res.code === 'rules_outdated') setReads((n) => n + 1);
  }

  // A newer text opens at its top, where the lead says why it is shown.
  const lead = rules?.newer ? errorText('rules_outdated') : again ? UPDATED : INTRO;

  return (
    <Placeholder
      key={rules?.newer ? rules.version : 'first'}
      title={term('screens.gate.rules.title')}
    >
      {!client ? (
        <Text tone="muted">{errorText('unavailable')}</Text>
      ) : error && (!rules || !onDone) ? (
        // A failed read gets a retry: nothing else on screen reads again.
        <ErrorState
          title={errorText(error)}
          retryLabel={term('app.error.retry')}
          onRetry={() => {
            setError(null);
            setReads((n) => n + 1);
          }}
        />
      ) : !onDone && !rules ? (
        <ActivityIndicator accessibilityLabel={t('app.loading')} />
      ) : (
        <View className="gap-3">
          {onDone ? (
            <Text accessibilityLabel={shownLabel(lead)}>
              <ShownText value={lead} />
            </Text>
          ) : null}
          {rules && rules.bodyLang !== lang ? (
            <Text tone="muted" accessibilityLabel={shownLabel(IN_ENGLISH)}>
              <ShownText value={IN_ENGLISH} />
            </Text>
          ) : null}
          {rules ? <Text testID="rules-body">{rules.body}</Text> : null}
          {error ? (
            <Text tone="destructive" accessibilityRole="alert">
              {errorText(error)}
            </Text>
          ) : null}
          {rules && onDone ? (
            <Button
              label={term('screens.gate.rules.accept')}
              disabled={busy}
              onPress={() => void accept()}
            />
          ) : null}
        </View>
      )}
    </Placeholder>
  );
}
