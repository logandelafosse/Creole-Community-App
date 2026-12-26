// The community's sign-up mode (K90): invite codes, admin approval, or open.
// A change applies to the next account that passes the age step. Opening
// sign-up to everyone asks first; the stricter modes save at once.
import type { Client } from '@kv/kernel';
import { errorText, t, term } from '@kv/localization';
import { Button, Card, Chip, ErrorState, Text } from '@kv/ui/native';
import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, View } from 'react-native';

import { getSignupMode } from '../admin';
import { setSignupMode, SIGNUP_MODES, type SignupMode } from '../invite';

type State =
  { kind: 'loading' } | { kind: 'error'; code: string } | { kind: 'ready'; mode: SignupMode };

export function SignupModeSetting({ client }: { client: Client }) {
  const [state, setState] = useState<State>({ kind: 'loading' });
  const [attempt, setAttempt] = useState(0);
  const [busy, setBusy] = useState(false);
  const [asking, setAsking] = useState(false);
  const [note, setNote] = useState<{ saved: boolean; code?: string } | null>(null);
  // Set at the press, before the screen draws again, so a double tap sends once.
  const sending = useRef(false);

  useEffect(() => {
    let live = true;
    void getSignupMode(client).then((res) => {
      if (live)
        setState(res.ok ? { kind: 'ready', mode: res.value } : { kind: 'error', code: res.code });
    });
    return () => {
      live = false;
    };
  }, [client, attempt]);

  const save = async (mode: SignupMode) => {
    if (sending.current) return;
    sending.current = true;
    setAsking(false);
    setBusy(true);
    setNote(null);
    const res = await setSignupMode(client, mode);
    sending.current = false;
    setBusy(false);
    if (res.ok) {
      setState({ kind: 'ready', mode });
      setNote({ saved: true });
    } else {
      setNote({ saved: false, code: res.code });
    }
  };

  const choose = (mode: SignupMode) => {
    if (state.kind !== 'ready' || sending.current) return;
    if (state.mode === mode) return setAsking(false);
    if (mode !== 'open') return void save(mode);
    setNote(null);
    setAsking(true);
  };

  return (
    <Card>
      <Text variant="title" accessibilityRole="header">
        {t('screens.admin.mode.title')}
      </Text>
      <Text tone="muted">{t('screens.admin.mode.intro')}</Text>
      {state.kind === 'loading' ? (
        <ActivityIndicator accessibilityLabel={t('app.loading')} />
      ) : null}
      {state.kind === 'error' ? (
        <ErrorState
          inline
          title={errorText(state.code)}
          retryLabel={term('app.error.retry')}
          onRetry={() => {
            setState({ kind: 'loading' });
            setAttempt((a) => a + 1);
          }}
        />
      ) : null}
      {state.kind === 'ready' ? (
        <View accessibilityRole="radiogroup" className="flex-row flex-wrap gap-2">
          {SIGNUP_MODES.map((mode) => (
            <Chip
              key={mode}
              role="radio"
              testID={`signup-mode-${mode}`}
              label={term(`screens.admin.mode.${mode}`)}
              selected={state.mode === mode}
              disabled={busy}
              onPress={() => choose(mode)}
            />
          ))}
        </View>
      ) : null}
      {asking ? (
        <View className="gap-2">
          <Text accessibilityLiveRegion="polite">{t('screens.admin.mode.openConfirm')}</Text>
          <View className="flex-row flex-wrap gap-2">
            <Button
              variant="destructive"
              label={term('screens.admin.mode.openYes')}
              onPress={() => void save('open')}
            />
            <Button
              variant="secondary"
              label={term('screens.admin.mode.openNo')}
              onPress={() => setAsking(false)}
            />
          </View>
        </View>
      ) : null}
      {note ? (
        <Text
          tone={note.saved ? 'muted' : 'destructive'}
          accessibilityRole={note.saved ? undefined : 'alert'}
          accessibilityLiveRegion="polite"
        >
          {note.saved ? t('screens.admin.mode.saved') : errorText(note.code ?? 'unknown')}
        </Text>
      ) : null}
    </Card>
  );
}
