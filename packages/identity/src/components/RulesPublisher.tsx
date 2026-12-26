// Publishing the community rules (K92). An admin edits the English text,
// starting from the current version, and publishes it as the next version
// after a confirm step. Every member then accepts it again (the gate's rules
// step). Other languages are added only when a checked text is supplied.
import type { Client } from '@kv/kernel';
import { errorText, t, term } from '@kv/localization';
import { Button, Card, ErrorState, Input, Text } from '@kv/ui/native';
import { useEffect, useState } from 'react';
import { ActivityIndicator, View } from 'react-native';

import { getRules, publishRules } from '../rules';

type Current =
  | { kind: 'loading' }
  | { kind: 'error'; code: string }
  | { kind: 'ready'; version: number | null; body: string };

type Props = {
  client: Client;
  /** A new version is out, and the admin has to accept it too. */
  onPublished?: () => void;
};

export function RulesPublisher({ client, onPublished }: Props) {
  const [current, setCurrent] = useState<Current>({ kind: 'loading' });
  const [attempt, setAttempt] = useState(0);
  const [draft, setDraft] = useState('');
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ text: string; error: boolean } | null>(null);

  useEffect(() => {
    let live = true;
    void getRules(client, 'en').then((res) => {
      if (!live) return;
      if (res.ok) {
        setCurrent({ kind: 'ready', version: res.value.version, body: res.value.body });
        setDraft(res.value.body);
      } else if (res.code === 'not_found') {
        setCurrent({ kind: 'ready', version: null, body: '' });
      } else {
        setCurrent({ kind: 'error', code: res.code });
      }
    });
    return () => {
      live = false;
    };
  }, [client, attempt]);

  if (current.kind === 'loading') {
    return (
      <Card>
        <ActivityIndicator accessibilityLabel={t('app.loading')} />
      </Card>
    );
  }
  if (current.kind === 'error') {
    return (
      <Card>
        <ErrorState
          title={errorText(current.code)}
          retryLabel={term('app.error.retry')}
          onRetry={() => {
            setCurrent({ kind: 'loading' });
            setAttempt((a) => a + 1);
          }}
        />
      </Card>
    );
  }

  const next = (current.version ?? 0) + 1;
  const canPublish = !busy && draft.trim() !== '' && draft !== current.body;

  const publish = async () => {
    setAsking(false);
    setBusy(true);
    setNote(null);
    const res = await publishRules(client, { en: draft });
    setBusy(false);
    if (!res.ok) {
      setNote({ text: errorText(res.code), error: true });
      return;
    }
    setNote({ text: t('screens.admin.rules.published', { version: res.value }), error: false });
    setAttempt((a) => a + 1);
    onPublished?.();
  };

  return (
    <Card>
      <Text tone="muted">{t('screens.admin.rules.intro')}</Text>
      <Text variant="label">
        {current.version === null
          ? t('screens.admin.rules.none')
          : t('screens.admin.rules.current', { version: current.version })}
      </Text>
      {note ? (
        <Text
          tone={note.error ? 'destructive' : 'muted'}
          accessibilityRole={note.error ? 'alert' : undefined}
          accessibilityLiveRegion="polite"
        >
          {note.text}
        </Text>
      ) : null}
      <Input
        label={term('screens.admin.rules.body')}
        value={draft}
        onChangeText={(v) => {
          setDraft(v);
          setAsking(false);
        }}
        multiline
        textAlignVertical="top"
        className="min-h-40"
      />
      <Text variant="caption" tone="muted">
        {t('screens.admin.rules.english')}
      </Text>
      {asking ? (
        <View className="gap-2">
          <Text accessibilityLiveRegion="polite">
            {t('screens.admin.rules.confirm', { version: next })}
          </Text>
          <View className="flex-row flex-wrap gap-2">
            <Button
              variant="primary"
              label={term('screens.admin.rules.yes')}
              disabled={!canPublish}
              onPress={() => void publish()}
            />
            <Button
              variant="secondary"
              label={term('screens.admin.rules.no')}
              onPress={() => setAsking(false)}
            />
          </View>
        </View>
      ) : (
        <Button
          variant="primary"
          label={term('screens.admin.rules.publish', { version: next })}
          disabled={!canPublish}
          onPress={() => setAsking(true)}
        />
      )}
    </Card>
  );
}
