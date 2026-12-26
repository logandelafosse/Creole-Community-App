// Moderators and admins (K91). An admin removes a role, or finds a member by
// name and names them a moderator or an admin, each after a confirm step. The
// server keeps the last admin and logs every change.
import type { Client } from '@kv/kernel';
import { errorText, t, term } from '@kv/localization';
import { Badge, Button, Card, EmptyState, ErrorState, Input, Text } from '@kv/ui/native';
import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, View } from 'react-native';

import {
  COMMUNITY_ROLES,
  getMyRoles,
  listStaff,
  setRole,
  type CommunityRole,
  type StaffMember,
} from '../admin';

type List =
  { kind: 'loading' } | { kind: 'error'; code: string } | { kind: 'ready'; items: StaffMember[] };

const nameOf = (m: StaffMember) => m.name ?? t('screens.admin.staff.unnamed');

type RowProps = {
  member: StaffMember;
  busy: boolean;
  /** Staff rows offer removal; search rows offer the roles the member lacks. */
  mode: 'staff' | 'found';
  /** The signed-in member's own row. */
  self: boolean;
  onChange: (member: StaffMember, role: CommunityRole, granted: boolean) => void;
};

function MemberRow({ member, busy, mode, self, onChange }: RowProps) {
  const [asking, setAsking] = useState<CommunityRole | null>(null);
  const name = nameOf(member);
  return (
    <View testID={`${mode}-row`} className="rounded-row bg-muted dark:bg-muted-dark gap-2 p-3">
      <Text variant="label">{name}</Text>
      {member.roles.length > 0 ? (
        <View className="flex-row flex-wrap gap-2">
          {member.roles.map((role) => (
            <Badge key={role} label={term(`screens.admin.staff.roles.${role}`)} />
          ))}
        </View>
      ) : null}
      {asking ? (
        <View className="gap-2">
          <Text accessibilityLiveRegion="polite">
            {mode === 'found'
              ? t(`screens.admin.staff.makeConfirm.${asking}`, { name })
              : asking === 'admin' && self
                ? t('screens.admin.staff.removeConfirm.adminSelf')
                : t(`screens.admin.staff.removeConfirm.${asking}`, { name })}
          </Text>
          <View className="flex-row flex-wrap gap-2">
            <Button
              variant={mode === 'found' ? 'primary' : 'destructive'}
              label={
                mode === 'found'
                  ? term(`screens.admin.staff.makeYes.${asking}`)
                  : term('screens.admin.staff.removeYes')
              }
              disabled={busy}
              onPress={() => {
                setAsking(null);
                onChange(member, asking, mode === 'found');
              }}
            />
            <Button
              variant="secondary"
              label={term(
                mode === 'found' ? 'screens.admin.staff.makeNo' : 'screens.admin.staff.removeNo',
              )}
              onPress={() => setAsking(null)}
            />
          </View>
        </View>
      ) : (
        <View className="flex-row flex-wrap gap-2">
          {mode === 'staff'
            ? member.roles.map((role) => (
                <Button
                  key={role}
                  variant="destructive"
                  label={term(`screens.admin.staff.remove.${role}`)}
                  accessibilityLabel={t(`screens.admin.staff.removeName.${role}`, { name })}
                  disabled={busy}
                  onPress={() => setAsking(role)}
                />
              ))
            : COMMUNITY_ROLES.filter((role) => !member.roles.includes(role)).map((role) => (
                <Button
                  key={role}
                  variant="secondary"
                  label={term(`screens.admin.staff.make.${role}`)}
                  accessibilityLabel={t(`screens.admin.staff.makeName.${role}`, { name })}
                  disabled={busy}
                  onPress={() => setAsking(role)}
                />
              ))}
        </View>
      )}
    </View>
  );
}

export type ModeratorsProps = {
  client: Client;
  /** The signed-in member's profile, to word the removal of their own admin role. */
  myActorId?: string | null;
  /** Called when the signed-in admin no longer is one, to leave the admin screen. */
  onLostAdmin?: () => void;
};

export function Moderators({ client, myActorId = null, onLostAdmin }: ModeratorsProps) {
  const [staff, setStaff] = useState<List>({ kind: 'loading' });
  const [attempt, setAttempt] = useState(0);
  const [query, setQuery] = useState('');
  const [found, setFound] = useState<List | null>(null);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ text: string; error: boolean } | null>(null);
  // Set at the press, before the screen draws again, so a double tap sends once.
  const sending = useRef(false);

  useEffect(() => {
    let live = true;
    void listStaff(client).then((res) => {
      if (live)
        setStaff(res.ok ? { kind: 'ready', items: res.value } : { kind: 'error', code: res.code });
    });
    return () => {
      live = false;
    };
  }, [client, attempt]);

  const search = async () => {
    if (!query.trim()) return;
    setFound({ kind: 'loading' });
    const res = await listStaff(client, query);
    setFound(res.ok ? { kind: 'ready', items: res.value } : { kind: 'error', code: res.code });
  };

  const change = async (member: StaffMember, role: CommunityRole, granted: boolean) => {
    if (sending.current) return;
    sending.current = true;
    setBusy(true);
    setNote(null);
    const res = await setRole(client, member.accountId, role, granted);
    sending.current = false;
    setBusy(false);
    if (!res.ok) {
      setNote({ text: errorText(res.code), error: true });
      return;
    }
    if (!granted && role === 'admin' && res.value) {
      // Removing an admin role may have been the caller's own.
      const mine = await getMyRoles(client);
      if (mine.ok && !mine.value.includes('admin')) {
        onLostAdmin?.();
        return;
      }
    }
    const name = nameOf(member);
    setNote({
      text: !res.value
        ? t('screens.admin.staff.unchanged')
        : granted
          ? t(`screens.admin.staff.granted.${role}`, { name })
          : t(`screens.admin.staff.removed.${role}`, { name }),
      error: false,
    });
    setFound(null);
    setAttempt((a) => a + 1);
  };

  return (
    <Card>
      <Text variant="title" accessibilityRole="header">
        {t('screens.admin.staff.title')}
      </Text>
      <Text tone="muted">{t('screens.admin.staff.intro')}</Text>
      {note ? (
        <Text
          tone={note.error ? 'destructive' : 'muted'}
          accessibilityRole={note.error ? 'alert' : undefined}
          accessibilityLiveRegion="polite"
        >
          {note.text}
        </Text>
      ) : null}
      {staff.kind === 'loading' ? (
        <ActivityIndicator accessibilityLabel={t('app.loading')} />
      ) : null}
      {staff.kind === 'error' ? (
        <ErrorState
          inline
          title={errorText(staff.code)}
          retryLabel={term('app.error.retry')}
          onRetry={() => {
            setStaff({ kind: 'loading' });
            setAttempt((a) => a + 1);
          }}
        />
      ) : null}
      {staff.kind === 'ready' && staff.items.length === 0 ? (
        <EmptyState title={term('screens.admin.staff.empty')} />
      ) : null}
      {staff.kind === 'ready'
        ? staff.items.map((m) => (
            <MemberRow
              key={m.accountId}
              member={m}
              busy={busy}
              mode="staff"
              self={!!myActorId && m.actorId === myActorId}
              onChange={change}
            />
          ))
        : null}

      <Input
        label={term('screens.admin.staff.searchLabel')}
        value={query}
        onChangeText={setQuery}
        returnKeyType="search"
        onSubmitEditing={() => void search()}
      />
      <Button
        variant="secondary"
        label={term('screens.admin.staff.search')}
        disabled={!query.trim() || found?.kind === 'loading'}
        onPress={() => void search()}
      />
      {found?.kind === 'loading' ? (
        <ActivityIndicator accessibilityLabel={t('app.loading')} />
      ) : null}
      {found?.kind === 'error' ? (
        <Text tone="destructive" accessibilityRole="alert">
          {errorText(found.code)}
        </Text>
      ) : null}
      {found?.kind === 'ready' && found.items.length === 0 ? (
        <Text tone="muted">{t('screens.admin.staff.noMatch')}</Text>
      ) : null}
      {found?.kind === 'ready'
        ? found.items.map((m) => (
            <MemberRow
              key={m.accountId}
              member={m}
              busy={busy}
              mode="found"
              self={false}
              onChange={change}
            />
          ))
        : null}
    </Card>
  );
}
