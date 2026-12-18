// Shows its children only to an admin (K90). The admin reads refuse anyone
// else on the server too; this keeps the admin screens out of their way.
import type { Client } from '@kv/kernel';
import { useEffect, useState, type ReactNode } from 'react';

import { getMyRoles } from '../admin';

type Props = {
  client: Client | null;
  children: ReactNode;
  /** Shown to anyone who is not an admin, and when the roles can't be read. */
  fallback?: ReactNode;
  /** Shown while the roles load. */
  loading?: ReactNode;
};

export function AdminOnly({ client, children, fallback = null, loading = null }: Props) {
  // The answer is kept with the client it came from, so a new client waits for its own.
  const [answer, setAnswer] = useState<{ from: Client; admin: boolean } | null>(null);

  useEffect(() => {
    if (!client) return;
    let live = true;
    void getMyRoles(client).then((res) => {
      if (live) setAnswer({ from: client, admin: res.ok && res.value.includes('admin') });
    });
    return () => {
      live = false;
    };
  }, [client]);

  const admin = !client ? false : answer?.from === client ? answer.admin : null;
  if (admin === null) return <>{loading}</>;
  return <>{admin ? children : fallback}</>;
}
