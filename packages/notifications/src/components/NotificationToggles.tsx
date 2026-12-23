import type { Client } from '@kv/kernel';
import { errorText, shownLabel, t, term } from '@kv/localization';
import { ShownText } from '@kv/localization/native';
import { Card, ErrorState, SwitchRow, Text } from '@kv/ui/native';
import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator } from 'react-native';

import { getPreferences, setPreference, type NotificationType, type Preference } from '../index';

const TITLE = term('notifications.settings.title');

export type NotificationTogglesProps = {
  /** Null in a build with no backend: an error shows instead of the switches. */
  client: Client | null;
};

/**
 * One switch per kind of notification. A change saves at once; if saving
 * fails, the switch goes back and the error shows. The choices live on the
 * server, so they come back after a reinstall.
 */
type Read = {
  client: Client | null;
  attempt: number;
  prefs: Preference[];
  loading: boolean;
  error: string | null;
};

const fresh = (client: Client | null, attempt = 0): Read => ({
  client,
  attempt,
  prefs: [],
  loading: client !== null,
  error: null,
});

export function NotificationToggles({ client }: NotificationTogglesProps) {
  const [read, setRead] = useState(() => fresh(client));
  const [busy, setBusy] = useState<NotificationType | null>(null);
  const [error, setError] = useState<string | null>(null);
  // A new client starts over: nothing of the old one's stays on screen.
  if (read.client !== client) {
    setRead(fresh(client));
    setBusy(null);
    setError(null);
  }
  // The client a save may still answer; cleared when the screen goes.
  const saving = useRef<Client | null>(null);
  useEffect(() => {
    saving.current = client;
    return () => {
      saving.current = null;
    };
  }, [client]);

  const { attempt } = read;
  useEffect(() => {
    // Each read answers only its own client and attempt.
    let live = true;
    if (client) {
      void getPreferences(client).then((res) => {
        if (!live) return;
        setRead((r) =>
          res.ok
            ? { ...r, loading: false, prefs: res.value }
            : { ...r, loading: false, error: errorText(res.code) },
        );
      });
    }
    return () => {
      live = false;
    };
  }, [client, attempt]);

  const put = (type: NotificationType, on: boolean) =>
    setRead((r) => ({ ...r, prefs: r.prefs.map((p) => (p.type === type ? { type, on } : p)) }));

  const change = async (type: NotificationType, on: boolean) => {
    if (!client || busy) return;
    put(type, on);
    setBusy(type);
    setError(null);
    const res = await setPreference(client, type, on);
    if (saving.current !== client) return;
    setBusy(null);
    if (!res.ok) {
      put(type, !on);
      setError(errorText(res.code));
    }
  };

  const body = !client ? (
    <Text tone="destructive" accessibilityRole="alert">
      {errorText('unavailable')}
    </Text>
  ) : read.loading ? (
    <ActivityIndicator accessibilityLabel={t('app.loading')} />
  ) : read.error ? (
    <ErrorState
      inline
      title={read.error}
      retryLabel={term('app.error.retry')}
      onRetry={() => setRead((r) => fresh(r.client, r.attempt + 1))}
    />
  ) : (
    read.prefs.map((p) => (
      <SwitchRow
        key={p.type}
        testID={`notification-toggle-${p.type}`}
        label={term(`notifications.settings.types.${p.type}`)}
        value={p.on}
        disabled={busy !== null}
        onValueChange={(on) => void change(p.type, on)}
      />
    ))
  );

  return (
    <Card>
      <Text variant="title" accessibilityRole="header" accessibilityLabel={shownLabel(TITLE)}>
        <ShownText value={TITLE} />
      </Text>
      <Text tone="muted">
        <ShownText value={term('notifications.settings.intro')} />
      </Text>
      {body}
      {error ? (
        <Text tone="destructive" accessibilityRole="alert">
          {error}
        </Text>
      ) : null}
    </Card>
  );
}
