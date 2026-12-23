// The community's sign-up mode (K90): invite codes, admin approval, or open.
// A change applies to the next account that passes the age step.
import type { Client } from '@kv/kernel';
import { errorText, t, term } from '@kv/localization';
import { Card, Chip, ErrorState, Text } from '@kv/ui/native';
import { useEffect, useState } from 'react';
import { ActivityIndicator, View } from 'react-native';

import { getSignupMode } from '../admin';
import { setSignupMode, SIGNUP_MODES, type SignupMode } from '../invite';

type State =
  { kind: 'loading' } | { kind: 'error'; code: string } | { kind: 'ready'; mode: SignupMode };

export function SignupModeSetting({ client }: { client: Client }) {
  const [state, setState] = useState<State>({ kind: 'loading' });
  const [attempt, setAttempt] = useState(0);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ saved: boolean; code?: string } | null>(null);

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

  const choose = async (mode: SignupMode) => {
    if (busy || state.kind !== 'ready' || state.mode === mode) return;
    setBusy(true);
    setNote(null);
    const res = await setSignupMode(client, mode);
    setBusy(false);
    if (res.ok) {
      setState({ kind: 'ready', mode });
      setNote({ saved: true });
    } else {
      setNote({ saved: false, code: res.code });
    }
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
              onPress={() => void choose(mode)}
            />
          ))}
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
