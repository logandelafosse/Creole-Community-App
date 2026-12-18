// Whether I organize the group a post is in (K89), so its menu offers Hide.
// The group view says my role; the server checks again on every hide.
import { getGroup } from '@kv/groups';
import type { Client } from '@kv/kernel';
import { useEffect, useState } from 'react';

export function useOrganizer(client: Client, groupId: string | null): boolean {
  const [organizer, setOrganizer] = useState<{ groupId: string; yes: boolean } | null>(null);
  useEffect(() => {
    if (!groupId) return;
    let live = true;
    void getGroup(client, groupId).then((res) => {
      const role = res.ok ? res.value.myRole : null;
      if (live) setOrganizer({ groupId, yes: role === 'organizer' || role === 'owner' });
    });
    return () => {
      live = false;
    };
  }, [client, groupId]);
  return !!groupId && organizer?.groupId === groupId && organizer.yes;
}
