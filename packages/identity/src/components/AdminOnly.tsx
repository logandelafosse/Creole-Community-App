// Shows its children only to an admin (K90), or with `roles` to anyone holding
// one of them. The server refuses everyone else too; this only keeps the
// screens out of their way.
import type { Client } from '@kv/kernel';
import { useEffect, useState, type ReactNode } from 'react';

import { getMyRoles, type CommunityRole } from '../admin';

type Props = {
  client: Client | null;
  children: ReactNode;
  /** Shown to anyone else, and when the roles can't be read. */
  fallback?: ReactNode;
  /** Shown while the roles load. */
  loading?: ReactNode;
  /** Who may see the children; admins only by default. */
  roles?: readonly CommunityRole[];
};

const STAFF: readonly CommunityRole[] = ['admin', 'moderator'];

export function AdminOnly({ client, children, fallback = null, loading = null, roles }: Props) {
  // The answer is kept with the client it came from, so a new client waits for its own.
  const [answer, setAnswer] = useState<{ from: Client; admin: boolean } | null>(null);

  useEffect(() => {
    if (!client) return;
    let live = true;
    void getMyRoles(client).then((res) => {
      const allowed = roles ?? ['admin'];
      if (live)
        setAnswer({ from: client, admin: res.ok && res.value.some((r) => allowed.includes(r)) });
    });
    return () => {
      live = false;
    };
  }, [client, roles]);

  const admin = !client ? false : answer?.from === client ? answer.admin : null;
  if (admin === null) return <>{loading}</>;
  return <>{admin ? children : fallback}</>;
}

/** Moderators and admins: the global moderation authority (K88). */
export function StaffOnly(props: Omit<Props, 'roles'>) {
  return <AdminOnly {...props} roles={STAFF} />;
}
