import type { Client } from '@kv/kernel';
import { acceptRules, getRules, type AccessState, type Rules as RulesText } from '@kv/identity';
import { errorText, shownLabel, term, useUiLanguage } from '@kv/localization';
import { ShownText } from '@kv/localization/native';
import { Button, Text } from '@kv/ui/native';
import { useEffect, useState } from 'react';
import { View } from 'react-native';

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
  const [rules, setRules] = useState<RulesText | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // Bumped to read the rules again, e.g. after a newer version was published.
  const [reads, setReads] = useState(0);

  useEffect(() => {
    if (!client) return;
    let live = true;
    void getRules(client, lang).then((res) => {
      if (!live) return;
      if (res.ok) setRules(res.value);
      else setError(res.code);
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

  const lead = again ? UPDATED : INTRO;

  return (
    <Placeholder title={term('screens.gate.rules.title')}>
      {!client ? (
        <Text tone="muted">{errorText('unavailable')}</Text>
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
