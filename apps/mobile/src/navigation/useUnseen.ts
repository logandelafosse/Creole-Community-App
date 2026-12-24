import { useRequestGate, type Client } from '@kv/kernel';
import { hasUnseen } from '@kv/notifications';
import { usePathname } from 'expo-router';
import { useEffect, useRef, useState } from 'react';
import { AppState } from 'react-native';

import { SECTIONS } from './tabs';

const LIST = '/notifications';
const TABS = SECTIONS.map((name) => `/${name}`);

/**
 * Whether the bell shows its dot. Asked again each time a tab comes back on
 * screen and when the app returns to the front; there is no live feed of
 * notifications. Opening the list marks them seen, so the dot goes at once. A
 * failed read leaves the dot as it was.
 */
export function useUnseen(client: Client | null): boolean {
  const path = usePathname();
  const gate = useRequestGate(client);
  const [unseen, setUnseen] = useState(false);
  const [shownPath, setShownPath] = useState(path);
  if (shownPath !== path) {
    setShownPath(path);
    if (path === LIST) setUnseen(false);
  }
  const onTab = TABS.includes(path);
  // An answer that comes once the list is open is older than the visit.
  const at = useRef(path);
  useEffect(() => {
    at.current = path;
  }, [path]);
  useEffect(() => {
    if (!client || !onTab) return;
    const ask = () =>
      void gate.latest(
        'unseen',
        () => hasUnseen(client),
        (res) => {
          if (res.ok && at.current !== LIST) setUnseen(res.value);
        },
      );
    ask();
    const sub = AppState.addEventListener('change', (s) => {
      if (s === 'active') ask();
    });
    return () => sub.remove();
  }, [client, gate, onTab, path]);
  return unseen;
}
