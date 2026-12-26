// The action log (K91): every moderation action and role change, newest
// first, with its note. Admins filter it by where it happened, who took it,
// and whom it was about. While a suspension runs or an approved claim's manager still has
// the page, its row offers to take it back (0115). The server lets only admins do either.
import { listStaff, type StaffMember } from '@kv/identity';
import type { Client } from '@kv/kernel';
import { errorText, formatDate, t, term } from '@kv/localization';
import { Button, Card, Chip, EmptyState, ErrorState, Input, Text } from '@kv/ui/native';
import { useEffect, useState } from 'react';
import { ActivityIndicator, View } from 'react-native';

import {
  listActions,
  undoAction,
  type ActionLogFilter,
  type ActionUndo,
  type LoggedAction,
} from '../index';
import { NoteSheet } from './NoteSheet';

const ACTIONS = [
  'hide',
  'restore',
  'warn',
  'suspend',
  'dismiss',
  'approve_claim',
  'reject_claim',
  'grant_admin',
  'grant_moderator',
  'revoke_admin',
  'revoke_moderator',
  'update_word_filter',
  'publish_rules',
  'end_suspension',
  'remove_manager',
] as const;
const SUBJECTS = ['profile', 'post', 'comment', 'message', 'community'] as const;
const SCOPES = ['all', 'global', 'group'] as const;

/** `value` if it is one of `known`, else 'other'. */
function known<T extends string>(known: readonly T[], value: string): T | 'other' {
  return (known as readonly string[]).includes(value) ? (value as T) : 'other';
}

type Person = { accountId: string; name: string };
type Found =
  { kind: 'loading' } | { kind: 'error'; code: string } | { kind: 'ready'; items: Person[] };
type Log =
  | { kind: 'loading' }
  | { kind: 'error'; code: string }
  | { kind: 'ready'; items: LoggedAction[]; next: string | null; more: boolean };

const person = (m: StaffMember): Person => ({
  accountId: m.accountId,
  name: m.name ?? t('screens.admin.staff.unnamed'),
});

/** Whom or what a row is about, for a question about it. */
const nameOf = (item: LoggedAction) => item.subjectName ?? t('screens.admin.staff.unnamed');

type RowProps = { item: LoggedAction; onUndo: (undo: ActionUndo) => void };

function ActionRow({ item, onUndo }: RowProps) {
  const action = known(ACTIONS, item.action);
  const subject = known(SUBJECTS, item.subjectType);
  return (
    <View testID="action-row" className="rounded-row bg-muted dark:bg-muted-dark gap-1 p-3">
      <Text variant="label">{t(`screens.admin.log.actions.${action}`)}</Text>
      <Text>
        {item.subjectName
          ? t('screens.admin.log.aboutName', { name: item.subjectName })
          : t(`screens.admin.log.subjects.${subject}`)}
      </Text>
      <Text>
        {item.note
          ? t('screens.admin.log.note', { note: item.note })
          : t('screens.admin.log.noNote')}
      </Text>
      <Text variant="caption" tone="muted">
        {item.byAccountId
          ? t('screens.admin.log.byLine', {
              name: item.byName ?? t('screens.admin.staff.unnamed'),
              date: formatDate(new Date(item.createdAt), 'dateTime'),
            })
          : t('screens.admin.log.bySystem', {
              date: formatDate(new Date(item.createdAt), 'dateTime'),
            })}
      </Text>
      <Text variant="caption" tone="muted">
        {t(`screens.admin.log.where.${item.scope.kind}`)}
      </Text>
      {item.undo === 'end_suspension' && item.suspendedUntil ? (
        <Text>
          {t('screens.admin.log.suspendedUntil', {
            date: formatDate(new Date(item.suspendedUntil), 'dateTime'),
          })}
        </Text>
      ) : null}
      {item.undo ? (
        <Button
          variant="secondary"
          label={term(`screens.admin.log.undo.${item.undo}.button`, { name: nameOf(item) })}
          onPress={() => item.undo && onUndo(item.undo)}
          className="self-start"
        />
      ) : null}
    </View>
  );
}

export function ActionLog({ client }: { client: Client }) {
  const [scope, setScope] = useState<(typeof SCOPES)[number]>('all');
  const [by, setBy] = useState<string | null>(null);
  const [about, setAbout] = useState<Person | null>(null);
  const [staff, setStaff] = useState<Person[]>([]);
  const [query, setQuery] = useState('');
  const [found, setFound] = useState<Found | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [undoing, setUndoing] = useState<{ item: LoggedAction; undo: ActionUndo } | null>(null);
  const [undone, setUndone] = useState<ActionUndo | 'unchanged' | null>(null);
  // The log is kept with the filters it was read for; other filters wait for their own.
  const key = JSON.stringify([scope, by, about?.accountId ?? null, attempt]);
  const [read, setRead] = useState<{ key: string; log: Log } | null>(null);
  const log: Log = read?.key === key ? read.log : { kind: 'loading' };
  const setLog = (next: Log) => setRead({ key, log: next });

  const filter: ActionLogFilter = {
    ...(scope !== 'all' ? { scope } : {}),
    ...(by ? { byAccount: by } : {}),
    ...(about ? { subjectAccount: about.accountId } : {}),
  };

  useEffect(() => {
    void listStaff(client).then((res) => res.ok && setStaff(res.value.map(person)));
  }, [client]);

  useEffect(() => {
    let live = true;
    void listActions(client, filter).then((res) => {
      if (live)
        setRead({
          key,
          log: res.ok
            ? { kind: 'ready', items: res.value.items, next: res.value.next, more: false }
            : { kind: 'error', code: res.code },
        });
    });
    return () => {
      live = false;
    };
    // The filter is built from the same state as `key`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [client, key]);

  const more = async () => {
    if (log.kind !== 'ready' || !log.next) return;
    // A page read for older filters is dropped once the filters change.
    const k = key;
    setLog({ ...log, more: true });
    const res = await listActions(client, filter, log.next);
    setRead((prev) =>
      prev?.key !== k || prev.log.kind !== 'ready'
        ? prev
        : {
            key: k,
            log: res.ok
              ? {
                  kind: 'ready',
                  items: [...prev.log.items, ...res.value.items],
                  next: res.value.next,
                  more: false,
                }
              : { kind: 'error', code: res.code },
          },
    );
  };

  const search = async () => {
    if (!query.trim()) return;
    setFound({ kind: 'loading' });
    const res = await listStaff(client, query);
    setFound(
      res.ok ? { kind: 'ready', items: res.value.map(person) } : { kind: 'error', code: res.code },
    );
  };

  return (
    <View className="gap-4">
      <Card>
        <Text tone="muted">{t('screens.admin.log.intro')}</Text>
        <Text variant="label">{t('screens.admin.log.scope')}</Text>
        <View className="flex-row flex-wrap gap-2" accessibilityRole="radiogroup">
          {SCOPES.map((s) => (
            <Chip
              key={s}
              role="radio"
              label={term(`screens.admin.log.scopes.${s}`)}
              selected={scope === s}
              onPress={() => setScope(s)}
            />
          ))}
        </View>
        <Text variant="label">{t('screens.admin.log.by')}</Text>
        <View className="flex-row flex-wrap gap-2" accessibilityRole="radiogroup">
          <Chip
            role="radio"
            label={term('screens.admin.log.anyone')}
            selected={by === null}
            onPress={() => setBy(null)}
          />
          {staff.map((p) => (
            <Chip
              key={p.accountId}
              role="radio"
              label={p.name}
              selected={by === p.accountId}
              onPress={() => setBy(p.accountId)}
            />
          ))}
        </View>
        <Text variant="label">{t('screens.admin.log.about')}</Text>
        {about ? (
          <View className="gap-2">
            <Text>{t('screens.admin.log.aboutName', { name: about.name })}</Text>
            <Button
              variant="secondary"
              label={term('screens.admin.log.clear')}
              onPress={() => setAbout(null)}
            />
          </View>
        ) : (
          <View className="gap-2">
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
            <View className="flex-row flex-wrap gap-2">
              {(found?.kind === 'ready' ? found.items : []).map((p) => (
                <Button
                  key={p.accountId}
                  variant="secondary"
                  label={p.name}
                  accessibilityLabel={t('screens.admin.log.aboutName', { name: p.name })}
                  onPress={() => {
                    setAbout(p);
                    setFound(null);
                    setQuery('');
                  }}
                />
              ))}
            </View>
          </View>
        )}
      </Card>

      {undone ? (
        <Text tone="muted" accessibilityLiveRegion="polite">
          {undone === 'unchanged'
            ? t('screens.admin.log.undo.unchanged')
            : t(`screens.admin.log.undo.${undone}.done`)}
        </Text>
      ) : null}
      {log.kind === 'loading' ? <ActivityIndicator accessibilityLabel={t('app.loading')} /> : null}
      {log.kind === 'error' ? (
        <ErrorState
          title={errorText(log.code)}
          retryLabel={term('app.error.retry')}
          onRetry={() => setAttempt((a) => a + 1)}
        />
      ) : null}
      {log.kind === 'ready' && log.items.length === 0 ? (
        <EmptyState title={term('screens.admin.log.empty')} />
      ) : null}
      {log.kind === 'ready'
        ? log.items.map((item) => (
            <ActionRow
              key={item.actionId}
              item={item}
              onUndo={(undo) => {
                setUndone(null);
                setUndoing({ item, undo });
              }}
            />
          ))
        : null}
      {log.kind === 'ready' && log.next ? (
        <Button
          variant="secondary"
          label={term('screens.admin.log.more')}
          disabled={log.more}
          onPress={() => void more()}
        />
      ) : null}
      {undoing ? (
        <NoteSheet
          open
          onOpenChange={(open) => !open && setUndoing(null)}
          id="undo"
          title={term(`screens.admin.log.undo.${undoing.undo}.title`, {
            name: nameOf(undoing.item),
          })}
          description={term(`screens.admin.log.undo.${undoing.undo}.body`)}
          confirm={term(`screens.admin.log.undo.${undoing.undo}.confirm`)}
          submit={(note) => undoAction(client, undoing.item.actionId, note)}
          onDone={(changed) => {
            // It can have ended, or been taken back by someone else, since the log was read.
            setUndone(changed ? undoing.undo : 'unchanged');
            // Another row's question may be open by now.
            setUndoing((u) => (u === undoing ? null : u));
            setAttempt((a) => a + 1);
          }}
        />
      ) : null}
    </View>
  );
}
