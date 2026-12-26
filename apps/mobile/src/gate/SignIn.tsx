import type { Client } from '@kv/kernel';
import {
  listSignInMethods,
  PROVIDERS,
  signIn,
  type Provider,
  type ProviderAdapter,
} from '@kv/identity';
import { errorText, shownLabel, t, term, type TermRef } from '@kv/localization';
import { ShownText } from '@kv/localization/native';
import { Button, ErrorState, Text } from '@kv/ui/native';
import { useEffect, useState, type ReactNode } from 'react';
import { ActivityIndicator, View } from 'react-native';

import { Placeholder } from '@/components/Placeholder';
import { deviceStorage } from '@/storage';

import { EmailCode } from './EmailCode';
import { sentCodeStore, type SentCode } from './sentCode';

const INTRO = term('screens.gate.signIn.intro');

const LABELS: Record<Provider, TermRef> = {
  google: term('screens.gate.signIn.google'),
  apple: term('screens.gate.signIn.apple'),
};

const isProvider = (m: string): m is Provider => (PROVIDERS as readonly string[]).includes(m);

type Listed = { providers: Provider[]; email: boolean };

type Props = {
  client: Client | null;
  adapter: ProviderAdapter | null;
  /** Called once a session exists; the gate decides where to go next. */
  onSignedIn: () => void;
  /** At the bottom of the screen, such as the feedback link (US-FB-13). */
  footer?: ReactNode;
};

/**
 * The sign-in methods the database lists and this build supports, one button
 * each. Email opens the two-step code form in place of the buttons; while a
 * code is out, the screen opens there.
 */
export function SignIn({ client, adapter, onSignedIn, footer }: Props) {
  const [methods, setMethods] = useState<Listed | null>(null);
  const [emailOpen, setEmailOpen] = useState(false);
  const [store] = useState(() => sentCodeStore(deviceStorage()));
  /** The code that was out when the screen opened; undefined until read. */
  const [sent, setSent] = useState<SentCode | null | undefined>(undefined);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [signInError, setSignInError] = useState<string | null>(null);
  const [busy, setBusy] = useState<Provider | null>(null);

  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (!client) return;
    let live = true;
    void listSignInMethods(client).then((res) => {
      if (!live) return;
      if (res.ok)
        setMethods({ providers: res.value.filter(isProvider), email: res.value.includes('email') });
      else setLoadError(res.code);
    });
    return () => {
      live = false;
    };
  }, [client, attempt]);

  useEffect(() => {
    let live = true;
    void store.load().then((kept) => {
      if (!live) return;
      setSent(kept);
      if (kept) setEmailOpen(true);
    });
    return () => {
      live = false;
    };
  }, [store]);

  function retry() {
    setLoadError(null);
    setAttempt((n) => n + 1);
  }

  async function press(provider: Provider) {
    if (!client || !adapter) return;
    setBusy(provider);
    setSignInError(null);
    const res = await signIn(client, provider, adapter);
    setBusy(null);
    if (!res.ok) setSignInError(res.code);
    else if (res.value === 'signed_in') onSignedIn();
    // 'cancelled' leaves the screen as it was; 'redirected' means the page is leaving.
  }

  return (
    <Placeholder hero title={term('screens.gate.signIn.title')} footer={footer}>
      {!client ? (
        <Text tone="muted">{errorText('unavailable')}</Text>
      ) : loadError ? (
        <ErrorState
          title={errorText(loadError)}
          retryLabel={term('app.error.retry')}
          onRetry={retry}
        />
      ) : methods === null || sent === undefined ? (
        <ActivityIndicator accessibilityLabel={t('app.loading')} />
      ) : emailOpen && methods.email ? (
        <EmailCode
          client={client}
          initial={sent}
          store={store}
          onSignedIn={onSignedIn}
          onBack={() => {
            setSent(null);
            setEmailOpen(false);
          }}
        />
      ) : (
        <View className="gap-3">
          <Text tone="muted" accessibilityLabel={shownLabel(INTRO)}>
            <ShownText value={INTRO} />
          </Text>
          {methods.providers.map((m) => (
            <Button
              key={m}
              label={LABELS[m]}
              disabled={busy !== null}
              onPress={() => void press(m)}
            />
          ))}
          {methods.email ? (
            <Button
              label={term('screens.gate.signIn.email')}
              variant="secondary"
              disabled={busy !== null}
              onPress={() => setEmailOpen(true)}
            />
          ) : null}
          {signInError ? (
            <Text tone="destructive" accessibilityRole="alert">
              {errorText(signInError)}
            </Text>
          ) : null}
        </View>
      )}
    </Placeholder>
  );
}
