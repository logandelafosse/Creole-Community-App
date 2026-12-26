// Shows its children only to an admin (K90), or with `roles` to anyone holding
// one of them. The server refuses everyone else too; this only keeps the
// screens out of their way.
import type { Client } from '@kv/kernel';
import { useEffect, useState, type ReactNode } from 'react';

import { getMyRoles, type CommunityRole } from '../admin';

type Props = {
  client: Client | null;
  children: ReactNode;
  /** Shown to anyone else, and when the roles can't be read and there is no `failed`. */
  fallback?: ReactNode;
  /** Shown when the roles can't be read, with why and a way to read them again. */
  failed?: (code: string, retry: () => void) => ReactNode;
  /** Shown while the roles load. */
  loading?: ReactNode;
  /** Who may see the children; admins only by default. */
  roles?: readonly CommunityRole[];
};

const STAFF: readonly CommunityRole[] = ['admin', 'moderator'];

export function AdminOnly({
  client,
  children,
  fallback = null,
  failed,
  loading = null,
  roles,
}: Props) {
  // The answer is kept with the client it came from, so a new client waits for its own.
  const [answer, setAnswer] = useState<{ from: Client; admin: boolean; error?: string } | null>(
    null,
  );
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (!client) return;
    let live = true;
    void getMyRoles(client).then((res) => {
      if (!live) return;
      const allowed = roles ?? ['admin'];
      setAnswer(
        res.ok
          ? { from: client, admin: res.value.some((r) => allowed.includes(r)) }
          : { from: client, admin: false, error: res.code },
      );
    });
    return () => {
      live = false;
    };
  }, [client, roles, attempt]);

  const mine = client && answer?.from === client ? answer : null;
  if (client && !mine) return <>{loading}</>;
  if (mine?.error && failed) {
    const retry = () => {
      setAnswer(null);
      setAttempt((n) => n + 1);
    };
    return <>{failed(mine.error, retry)}</>;
  }
  return <>{mine?.admin ? children : fallback}</>;
}

/** Moderators and admins: the global moderation authority (K88). */
export function StaffOnly(props: Omit<Props, 'roles'>) {
  return <AdminOnly {...props} roles={STAFF} />;
}
