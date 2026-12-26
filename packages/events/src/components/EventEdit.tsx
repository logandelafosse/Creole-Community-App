// Edit an event (K85): its title, description, start and end on the event's
// own clock, and its place or online link. Only what changed is sent, and the
// open event screens read the event again once it is saved. A change that is held
// says why it waits before going back. Switching between
// online and in person waits for the create form (K84) to be shared here.
import { contentStatusKey, heldReasonKey } from '@kv/content';
import type { Client } from '@kv/kernel';
import { errorText, t, term } from '@kv/localization';
import { Button, EmptyState, ErrorState, Input, Text } from '@kv/ui/native';
import { useRef, useState } from 'react';
import { ActivityIndicator, View } from 'react-native';

import {
  checkDraft,
  draftOf,
  eventsChanged,
  isOver,
  nextDayEnd,
  patchOf,
  updateEvent,
  useEvent,
  type CommunityEvent,
  type EditDraft,
  type EditDraftErrors,
  type UpdatedEvent,
} from '../index';
import { NextDayNote } from './EventParts';

export type EventEditProps = { client: Client; eventId: string; onSaved: () => void };

type FormProps = { client: Client; event: CommunityEvent; onSaved: () => void };

function Form({ client, event, onSaved }: FormProps) {
  const [draft, setDraft] = useState<EditDraft>(() => draftOf(event));
  const [errors, setErrors] = useState<EditDraftErrors>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [held, setHeld] = useState<UpdatedEvent | null>(null);
  // Set at the press, before the screen draws again, so a double tap sends once.
  const sending = useRef(false);
  const online = event.mode === 'online';

  const field = (name: keyof EditDraft) => ({
    value: draft[name],
    onChangeText: (value: string) => setDraft((d) => ({ ...d, [name]: value })),
    error: errors[name] ? term(`screens.eventEdit.errors.${errors[name]}`) : undefined,
  });

  const save = async () => {
    if (sending.current) return;
    const found = checkDraft(event, draft);
    setErrors(found);
    setFormError(null);
    if (Object.keys(found).length > 0) return;
    const patch = patchOf(event, draft);
    if (Object.keys(patch).length === 0) return onSaved();
    sending.current = true;
    setBusy(true);
    const res = await updateEvent(client, event.id, patch);
    sending.current = false;
    setBusy(false);
    if (!res.ok) return setFormError(res.code);
    eventsChanged();
    if (res.value.state === 'held') setHeld(res.value);
    else onSaved();
  };

  const nextDay = nextDayEnd(event, draft);

  const fields = {
    title: field('title'),
    description: field('description'),
    starts: field('starts'),
    ends: field('ends'),
    where: field('where'),
  };

  if (held) {
    const reason = heldReasonKey(held);
    const status = contentStatusKey(held);
    return (
      <View className="gap-4">
        <Text accessibilityRole="alert" accessibilityLiveRegion="polite">
          {reason && status ? `${t(reason)} ${t(status)}` : ''}
        </Text>
        <Button label={term('screens.eventNew.open')} onPress={onSaved} className="self-start" />
      </View>
    );
  }

  return (
    <View className="gap-4">
      <Input testID="event-edit-title" label={term('screens.eventEdit.name')} {...fields.title} />
      <Input
        testID="event-edit-description"
        label={term('screens.eventEdit.description')}
        multiline
        {...fields.description}
      />
      <Text tone="muted">
        {t('screens.eventEdit.timeHint', { zone: event.timeZone.replace(/_/g, ' ') })}
      </Text>
      <Input
        testID="event-edit-starts"
        label={term('screens.eventEdit.starts')}
        autoCapitalize="none"
        {...fields.starts}
      />
      <Input
        testID="event-edit-ends"
        label={term('screens.eventEdit.ends')}
        autoCapitalize="none"
        {...fields.ends}
      />
      {nextDay ? <NextDayNote day={nextDay.slice(0, 10)} /> : null}
      <Input
        testID="event-edit-where"
        label={term(online ? 'screens.eventEdit.link' : 'screens.eventEdit.place')}
        autoCapitalize={online ? 'none' : 'sentences'}
        keyboardType={online ? 'url' : 'default'}
        {...fields.where}
      />
      {formError ? (
        <Text tone="destructive" accessibilityRole="alert">
          {errorText(formError)}
        </Text>
      ) : null}
      <Button
        testID="event-edit-save"
        label={term('screens.eventEdit.save')}
        disabled={busy}
        onPress={() => void save()}
      />
    </View>
  );
}

/** The edit form for an event the caller may manage that is still to come. */
export function EventEdit({ client, eventId, onSaved }: EventEditProps) {
  const ev = useEvent(client, eventId);
  if (ev.load.kind === 'loading') {
    return <ActivityIndicator accessibilityLabel={t('app.loading')} />;
  }
  if (ev.load.kind === 'error') {
    return (
      <ErrorState
        title={errorText(ev.load.code)}
        retryLabel={term('app.error.retry')}
        onRetry={ev.retry}
      />
    );
  }
  const event = ev.load.kind === 'ready' ? ev.load.event : null;
  if (!event || !event.mine || event.state === 'cancelled' || isOver(event)) {
    return (
      <EmptyState
        title={term('screens.eventEdit.cannotTitle')}
        body={term('screens.eventEdit.cannotBody')}
      />
    );
  }
  return <Form key={event.id} client={client} event={event} onSaved={onSaved} />;
}
