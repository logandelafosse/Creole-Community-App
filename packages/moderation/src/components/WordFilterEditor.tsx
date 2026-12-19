// The word filter editor (K92). An admin adds a term to the block or hold
// list, moves one to the other list, or removes one after a confirm step.
// The server normalizes terms, applies a change to the next write and logs it.
import type { Client } from '@kv/kernel';
import { errorText, t, term } from '@kv/localization';
import { Button, Card, EmptyState, ErrorState, Input, Text } from '@kv/ui/native';
import { useEffect, useState } from 'react';
import { ActivityIndicator, View } from 'react-native';

import {
  FILTER_LISTS,
  MAX_FILTER_TERM,
  listWordFilter,
  updateWordFilter,
  type FilterList,
  type FilterTerm,
  type WordFilterPatch,
} from '../index';

type Terms =
  { kind: 'loading' } | { kind: 'error'; code: string } | { kind: 'ready'; items: FilterTerm[] };

const other = (list: FilterList): FilterList => (list === 'block' ? 'hold' : 'block');

type RowProps = { item: FilterTerm; busy: boolean; onSave: (patch: WordFilterPatch) => void };

function TermRow({ item, busy, onSave }: RowProps) {
  const [asking, setAsking] = useState(false);
  const target = other(item.list);
  return (
    <View testID="filter-row" className="rounded-row bg-muted dark:bg-muted-dark gap-2 p-3">
      <Text variant="label">{item.term}</Text>
      {asking ? (
        <View className="gap-2">
          <Text accessibilityLiveRegion="polite">
            {t('screens.admin.wordFilter.removeConfirm', { term: item.term })}
          </Text>
          <View className="flex-row flex-wrap gap-2">
            <Button
              variant="destructive"
              label={term('screens.admin.wordFilter.removeYes')}
              disabled={busy}
              onPress={() => {
                setAsking(false);
                onSave({ remove: [item.term] });
              }}
            />
            <Button
              variant="secondary"
              label={term('screens.admin.wordFilter.removeNo')}
              onPress={() => setAsking(false)}
            />
          </View>
        </View>
      ) : (
        <View className="flex-row flex-wrap gap-2">
          <Button
            variant="secondary"
            label={term(`screens.admin.wordFilter.move.${target}`)}
            accessibilityLabel={t(`screens.admin.wordFilter.moveName.${target}`, {
              term: item.term,
            })}
            disabled={busy}
            onPress={() => onSave({ [target]: [item.term] })}
          />
          <Button
            variant="destructive"
            label={term('screens.admin.wordFilter.remove')}
            accessibilityLabel={t('screens.admin.wordFilter.removeName', { term: item.term })}
            disabled={busy}
            onPress={() => setAsking(true)}
          />
        </View>
      )}
    </View>
  );
}

export function WordFilterEditor({ client }: { client: Client }) {
  const [terms, setTerms] = useState<Terms>({ kind: 'loading' });
  const [attempt, setAttempt] = useState(0);
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ text: string; error: boolean } | null>(null);

  useEffect(() => {
    let live = true;
    void listWordFilter(client).then((res) => {
      if (live)
        setTerms(res.ok ? { kind: 'ready', items: res.value } : { kind: 'error', code: res.code });
    });
    return () => {
      live = false;
    };
  }, [client, attempt]);

  // Only an add from the input clears it; a move or remove from a row keeps it.
  const save = async (patch: WordFilterPatch, fromInput = false) => {
    setBusy(true);
    setNote(null);
    const res = await updateWordFilter(client, patch);
    setBusy(false);
    if (!res.ok) {
      setNote({ text: errorText(res.code), error: true });
      return;
    }
    setNote({
      text: t(
        res.value > 0 ? 'screens.admin.wordFilter.saved' : 'screens.admin.wordFilter.unchanged',
      ),
      error: false,
    });
    if (fromInput) setDraft('');
    setAttempt((a) => a + 1);
  };

  const tooLong = draft.trim().length > MAX_FILTER_TERM;

  return (
    <Card>
      <Text tone="muted">{t('screens.admin.wordFilter.intro')}</Text>
      <Input
        label={term('screens.admin.wordFilter.newTerm')}
        value={draft}
        onChangeText={setDraft}
        autoCapitalize="none"
        autoCorrect={false}
        error={
          tooLong ? term('screens.admin.wordFilter.tooLong', { max: MAX_FILTER_TERM }) : undefined
        }
      />
      <View className="flex-row flex-wrap gap-2">
        {FILTER_LISTS.map((list) => (
          <Button
            key={list}
            variant="secondary"
            label={term(`screens.admin.wordFilter.add.${list}`)}
            disabled={busy || !draft.trim() || tooLong}
            onPress={() => void save({ [list]: [draft] }, true)}
          />
        ))}
      </View>
      {note ? (
        <Text
          tone={note.error ? 'destructive' : 'muted'}
          accessibilityRole={note.error ? 'alert' : undefined}
          accessibilityLiveRegion="polite"
        >
          {note.text}
        </Text>
      ) : null}
      {terms.kind === 'loading' ? (
        <ActivityIndicator accessibilityLabel={t('app.loading')} />
      ) : null}
      {terms.kind === 'error' ? (
        <ErrorState
          title={errorText(terms.code)}
          retryLabel={term('app.error.retry')}
          onRetry={() => {
            setTerms({ kind: 'loading' });
            setAttempt((a) => a + 1);
          }}
        />
      ) : null}
      {terms.kind === 'ready' && terms.items.length === 0 ? (
        <EmptyState title={term('screens.admin.wordFilter.empty')} />
      ) : null}
      {terms.kind === 'ready'
        ? FILTER_LISTS.map((list) => {
            const items = terms.items.filter((i) => i.list === list);
            return items.length > 0 ? (
              <View key={list} className="gap-2">
                <Text variant="label" accessibilityRole="header">
                  {t(`screens.admin.wordFilter.lists.${list}`)}
                </Text>
                {items.map((item) => (
                  <TermRow key={item.term} item={item} busy={busy} onSave={(p) => void save(p)} />
                ))}
              </View>
            ) : null;
          })
        : null}
    </Card>
  );
}
