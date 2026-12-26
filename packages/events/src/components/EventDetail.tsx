// An event (K83), on its announcing post's screen above the post's reactions
// and comments: when, in the phone's zone (and the event's own when that reads
// another clock), where or the online link, the organizer, Going with its
// count, and Add to calendar. A cancelled or finished event keeps only what
// it was. Its organizer (or a manager of its page) gets Edit and Cancel event
// (K85); cancelling asks first, and the screen reads the event again after.
import type { Client, Result } from '@kv/kernel';
import { openExternal } from '@kv/kernel/native';
import { errorText, t, term } from '@kv/localization';
import { ShownText } from '@kv/localization/native';
import { Badge, Button, Card, EmptyState, ErrorState, Text } from '@kv/ui/native';
import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Pressable, View } from 'react-native';

import { addToPhoneCalendar } from './addToCalendar';
import {
  cancelEvent,
  eventTimes,
  eventsChanged,
  isOver,
  useEvent,
  type CommunityEvent,
} from '../index';
import { DatePill, whereText } from './EventParts';

export type EventDetailProps = {
  client: Client;
  eventId: string;
  onOpenOrganizer: (actorId: string) => void;
  /** Opens the edit screen; without it, the organizer gets Cancel event only. */
  onEdit?: (eventId: string) => void;
  /** Told the event each time it is read or changes here, so the screen around it can follow. */
  onEvent?: (event: CommunityEvent) => void;
};

function Organizer({ event, onOpen }: { event: CommunityEvent; onOpen: () => void }) {
  const { organizer } = event;
  if (organizer.hidden || !organizer.name) {
    return (
      <Text tone="muted">
        <ShownText value={term('content.feedItem.unavailableAuthor')} />
      </Text>
    );
  }
  const text = t('screens.event.organizer', { name: organizer.name });
  return (
    <Pressable
      testID="event-organizer"
      accessibilityRole="link"
      accessibilityLabel={text}
      accessibilityHint={t('screens.event.organizerHint')}
      onPress={onOpen}
      className="min-h-touch min-w-touch justify-center self-start"
    >
      <Text className="text-primary dark:text-primary-dark">{text}</Text>
    </Pressable>
  );
}

export function EventDetail({
  client,
  eventId,
  onOpenOrganizer,
  onEdit,
  onEvent,
}: EventDetailProps) {
  const ev = useEvent(client, eventId);
  const [note, setNote] = useState<{ error: string } | { downloaded: true } | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [saving, setSaving] = useState(false);
  const adding = useRef(false);
  const shown = ev.load.kind === 'ready' ? ev.load.event : null;
  useEffect(() => {
    if (shown) onEvent?.(shown);
  }, [shown, onEvent]);

  if (ev.load.kind === 'loading') {
    return <ActivityIndicator className="py-6" accessibilityLabel={t('app.loading')} />;
  }
  if (ev.load.kind === 'error') {
    return (
      <ErrorState
        inline
        title={errorText(ev.load.code)}
        retryLabel={term('app.error.retry')}
        onRetry={ev.retry}
      />
    );
  }
  if (ev.load.kind === 'gone') {
    return (
      <EmptyState title={term('screens.event.goneTitle')} body={term('screens.event.goneBody')} />
    );
  }

  const { event } = ev.load;
  const { day, hours, inEventZone } = eventTimes(event);
  const cancelled = event.state === 'cancelled';
  const open = !cancelled && !isOver(event);

  // Join online or Add to calendar: one at a time; keeps why it failed, or that a file downloaded.
  const act = async (run: () => Promise<Result<unknown>>) => {
    if (adding.current) return;
    adding.current = true;
    setNote(null);
    const res = await run();
    adding.current = false;
    if (!res.ok) setNote({ error: res.code });
    else if (res.value === 'downloaded') setNote({ downloaded: true });
  };
  const failure = ev.goingError ?? (note && 'error' in note ? note.error : null);
  const cancel = () =>
    act(async () => {
      setSaving(true);
      const res = await cancelEvent(client, event.id);
      setSaving(false);
      if (res.ok) {
        setConfirming(false);
        eventsChanged();
      }
      return res;
    });

  return (
    <Card testID="event-detail" className="mx-3">
      <View className="flex-row items-start gap-3">
        <DatePill event={event} />
        <Text variant="heading" accessibilityRole="header" className="min-w-0 flex-1">
          {event.title}
        </Text>
      </View>
      {cancelled ? (
        <Badge label={term('screens.events.cancelled')} className="self-start" />
      ) : !open ? (
        <Text tone="muted">
          <ShownText value={term('screens.event.over')} />
        </Text>
      ) : null}
      <View className="gap-1">
        <Text variant="label">{day}</Text>
        <Text>{hours}</Text>
        {inEventZone ? (
          <Text tone="muted" testID="event-zone">
            {t('screens.event.eventZone', { time: inEventZone })}
          </Text>
        ) : null}
      </View>
      {event.mode === 'online' && event.onlineUrl ? (
        <Button
          variant="secondary"
          label={term('screens.event.joinOnline')}
          accessibilityHint={t('screens.event.joinHint')}
          onPress={() => void act(() => openExternal(event.onlineUrl ?? ''))}
          className="self-start"
        />
      ) : (
        <Text>{whereText(event)}</Text>
      )}
      {event.description ? <Text>{event.description}</Text> : null}
      <Organizer event={event} onOpen={() => onOpenOrganizer(event.organizer.actorId)} />
      <Text tone="muted" testID="event-going-count">
        {t('screens.events.going', { count: event.goingCount })}
      </Text>
      {open ? (
        <View className="flex-row flex-wrap gap-2">
          <Button
            testID="event-going"
            variant={event.going ? 'secondary' : 'primary'}
            label={term(event.going ? 'screens.event.goingYes' : 'screens.event.goingNo')}
            accessibilityRole="switch"
            accessibilityState={{ checked: event.going }}
            onPress={() => void ev.toggleGoing()}
          />
          <Button
            testID="event-add-calendar"
            variant="secondary"
            label={term('screens.event.addToCalendar')}
            onPress={() => void act(() => addToPhoneCalendar(event))}
          />
        </View>
      ) : null}
      {event.mine && open ? (
        <View className="flex-row flex-wrap gap-2">
          {onEdit ? (
            <Button
              testID="event-edit"
              variant="secondary"
              label={term('screens.event.edit')}
              onPress={() => onEdit(event.id)}
            />
          ) : null}
          <Button
            testID="event-cancel"
            variant="secondary"
            label={term('screens.event.cancel')}
            onPress={() => setConfirming(true)}
          />
        </View>
      ) : null}
      {confirming && open ? (
        <View testID="event-cancel-confirm" className="gap-2">
          <Text accessibilityRole="alert" accessibilityLiveRegion="polite">
            {t('screens.event.cancelConfirm')}
          </Text>
          <View className="flex-row flex-wrap gap-2">
            <Button
              variant="destructive"
              label={term(saving ? 'screens.event.cancelling' : 'screens.event.cancelYes')}
              disabled={saving}
              onPress={() => void cancel()}
            />
            <Button
              variant="secondary"
              label={term('screens.event.cancelNo')}
              onPress={() => setConfirming(false)}
            />
          </View>
        </View>
      ) : null}
      {failure || note ? (
        <Text tone={failure ? 'destructive' : 'muted'} accessibilityRole="alert">
          {failure ? errorText(failure) : t('screens.event.downloaded')}
        </Text>
      ) : null}
    </Card>
  );
}
