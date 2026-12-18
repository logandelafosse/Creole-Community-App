// Notifications: platform-neutral entry (API client, hooks, types). No react-native imports here.
// The inbox and its switches (K72). A notification is a type, an actor and
// ids (K70), never text: screens make its sentence from catalog keys.
import { ok, type Client, type Result } from '@kv/kernel';

/** The kinds of notification this build knows, in the order the switches show. */
export type NotificationType = 'new_message' | 'reply' | 'new_follower' | 'join_request';

export const NOTIFICATION_TYPES: readonly NotificationType[] = [
  'new_message',
  'reply',
  'new_follower',
  'join_request',
];

export const isNotificationType = (v: unknown): v is NotificationType =>
  NOTIFICATION_TYPES.includes(v as NotificationType);

/** Whether a kind of notification reaches me. Kept on the server, so it survives a reinstall. */
export type Preference = { type: NotificationType; on: boolean };

/** My switches, one per type this build knows, in NOTIFICATION_TYPES order. */
export async function getPreferences(client: Client): Promise<Result<Preference[]>> {
  const res = await client.rpc('get_preferences', {});
  if (!res.ok) return res;
  const on = new Map(res.value.map((r) => [r.type, r.on === true]));
  return ok(
    NOTIFICATION_TYPES.filter((type) => on.has(type)).map((type) => ({
      type,
      on: on.get(type) === true,
    })),
  );
}

/** Turn one type on or off; it takes effect for the next notification. */
export async function setPreference(
  client: Client,
  type: NotificationType,
  on: boolean,
): Promise<Result<null>> {
  const res = await client.rpc('set_preference', { type, on });
  return res.ok ? ok(null) : res;
}
