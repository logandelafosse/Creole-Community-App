// Parts the events list and the event screen share.
import { formatDate, shownLabel, t, term } from '@kv/localization';
import { ShownText } from '@kv/localization/native';
import { Text } from '@kv/ui/native';
import { View } from 'react-native';

import type { CommunityEvent } from '../index';

/** Where an event is: its place, or Online. */
export const whereText = (event: CommunityEvent) =>
  event.mode === 'online' ? t('screens.events.online') : (event.place ?? '');

/** Under a form's end time: which day an end earlier than the start is on (YYYY-MM-DD). */
export function NextDayNote({ day }: { day: string }) {
  const note = term('screens.events.endsNextDay', {
    date: formatDate(new Date(`${day}T12:00:00Z`), 'monthDay', undefined, 'UTC'),
  });
  return (
    <Text tone="muted" accessibilityLiveRegion="polite" accessibilityLabel={shownLabel(note)}>
      <ShownText value={note} />
    </Text>
  );
}

/** The day in a gold-tint pill (the design's event dates), in the phone's zone. */
export function DatePill({ event }: { event: CommunityEvent }) {
  const day = formatDate(new Date(event.startsAt), 'monthDay');
  return (
    <View
      aria-hidden
      importantForAccessibility="no-hide-descendants"
      className="rounded-row bg-accent-soft dark:bg-accent-soft-dark items-center justify-center self-start px-3 py-2"
    >
      <Text variant="label" className="text-center">
        {day}
      </Text>
    </View>
  );
}
