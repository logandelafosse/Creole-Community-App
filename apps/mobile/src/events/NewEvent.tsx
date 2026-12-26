// Create an event (K84). The form checks its fields with validateEvent, which
// matches the server's checks, then makes one call: events.createEvent, which
// also publishes the announcing post. The zone starts as the phone's. Group
// choices are the groups I may post in, as in the composer. A refusal keeps
// the form with the reason in plain words; a held event says why it waits.
import {
  CONTENT_LANGUAGE_KEYS,
  CONTENT_LANGUAGES,
  contentStatusKey,
  heldReasonKey,
  isContentLanguage,
  type ContentLanguage,
} from '@kv/content';
import {
  createEvent,
  endsNextDay,
  EVENT_LIMITS,
  filterZones,
  phoneTimeZone,
  timeZoneChoices,
  validateEvent,
  type CreatedEvent,
  type EventDraft,
  type EventErrors,
} from '@kv/events';
import { NextDayNote } from '@kv/events/native';
import { listPostableGroups, type PostableGroup } from '@kv/groups';
import { isLostAnswer, type Client } from '@kv/kernel';
import { useSendKey } from '@kv/kernel/native';
import { errorText, shownLabel, t, term, uiLanguage, type TermRef } from '@kv/localization';
import { ShownText } from '@kv/localization/native';
import { Button, Chip, FormScroll, Input, Text, ScreenTop } from '@kv/ui/native';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Platform, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { composeEpoch } from '@/compose/draft';

type Props = {
  client: Client | null;
  /** Made, up or held: the lists read again. */
  onCreated: (created: CreatedEvent) => void;
  /** Opens the event's announcing post. */
  onOpen: (postId: string) => void;
  /** No answer came and the screen is closed: the event may be there. */
  onUnsure: () => void;
  onCancel: () => void;
};

const MODE_KEYS = {
  in_person: 'screens.events.inPerson',
  online: 'screens.events.online',
} as const;
/** The text fields' labels. */
const LABELS = {
  title: 'screens.eventNew.name',
  date: 'screens.eventNew.date',
  startTime: 'screens.eventNew.startTime',
  endTime: 'screens.eventNew.endTime',
  place: 'screens.eventNew.place',
  onlineUrl: 'screens.eventNew.link',
  description: 'screens.eventNew.description',
} as const;
type TextField = keyof typeof LABELS;
const TIMES = ['startTime', 'endTime'] as const;
/** Zones shown at once while searching. */
const ZONES_SHOWN = 12;
/** iOS's number pad has no "-" or ":"; this one has digits and punctuation. */
const DIGITS = Platform.OS === 'ios' ? 'numbers-and-punctuation' : 'default';

function messages(e: EventErrors): Partial<Record<keyof EventErrors, TermRef>> {
  const time = term('screens.eventNew.errors.time');
  return {
    title: e.title && term('screens.eventNew.errors.title', { max: EVENT_LIMITS.title }),
    description:
      e.description &&
      term('screens.eventNew.errors.description', { max: EVENT_LIMITS.description }),
    date:
      e.date === 'too_far'
        ? term('screens.eventNew.errors.dateTooFar')
        : e.date && term('screens.eventNew.errors.date'),
    startTime: e.startTime && time,
    endTime:
      e.endTime === 'before_start'
        ? term('screens.eventNew.errors.endBeforeStart')
        : e.endTime && time,
    place: e.place && term('screens.eventNew.errors.place', { max: EVENT_LIMITS.place }),
    onlineUrl: e.onlineUrl && term('screens.eventNew.errors.link', { max: EVENT_LIMITS.onlineUrl }),
  };
}

function Choices({ label, children }: { label: TermRef; children: ReactNode }) {
  return (
    <View className="gap-2" accessibilityRole="radiogroup" accessibilityLabel={shownLabel(label)}>
      <Text variant="title" accessibilityRole="header">
        <ShownText value={label} />
      </Text>
      <View className="flex-row flex-wrap gap-2">{children}</View>
    </View>
  );
}

function Alert({ children }: { children: ReactNode }) {
  return (
    <Text tone="destructive" accessibilityRole="alert" accessibilityLiveRegion="polite">
      {children}
    </Text>
  );
}

function Form({
  client,
  onCreated,
  onOpen,
  onUnsure,
}: Omit<Props, 'onCancel'> & { client: Client }) {
  const [draft, setDraft] = useState<EventDraft>(() => ({
    title: '',
    description: '',
    date: '',
    startTime: '',
    endTime: '',
    timeZone: phoneTimeZone(),
    mode: 'in_person',
    place: '',
    onlineUrl: '',
  }));
  const set = (patch: Partial<EventDraft>) => setDraft((d) => ({ ...d, ...patch }));
  const [zoneSearch, setZoneSearch] = useState<string | null>(null);
  const zones = useMemo(() => timeZoneChoices(), []);
  const [groupId, setGroupId] = useState<string | null>(null);
  const [groups, setGroups] = useState<{ list: PostableGroup[]; error: string | null } | null>(
    null,
  );
  const [language, setLanguage] = useState<ContentLanguage>(() => {
    const ui = uiLanguage();
    return isContentLanguage(ui) ? ui : 'en';
  });
  const [errors, setErrors] = useState<EventErrors>({});
  const [formError, setFormError] = useState<TermRef | string | null>(null);
  const [busy, setBusy] = useState(false);
  const [held, setHeld] = useState<CreatedEvent | null>(null);
  // Set before the call, so a second quick press makes no second event.
  const creating = useRef(false);
  const sendKey = useSendKey();
  // Cancel or Back while creating: the lists still read again, but nothing opens.
  const open = useRef(true);
  useEffect(() => () => void (open.current = false), []);

  const [loads, setLoads] = useState(0);
  useEffect(() => {
    let live = true;
    void listPostableGroups(client).then((res) => {
      if (live)
        setGroups(res.ok ? { list: res.value, error: null } : { list: [], error: res.code });
    });
    return () => {
      live = false;
    };
  }, [client, loads]);

  // A chosen group I may no longer post in stays chosen until I pick again.
  // When the groups couldn't be read, it isn't known to be gone: Create waits.
  const groupUnread = Boolean(groups?.error && groupId);
  const groupGone = Boolean(
    groups && !groups.error && groupId && !groups.list.some((g) => g.id === groupId),
  );

  async function create() {
    if (creating.current || groupGone || groupUnread) return;
    setFormError(null);
    const { errors: found, fields } = validateEvent(draft);
    setErrors(found);
    if (!fields) return;
    creating.current = true;
    setBusy(true);
    const epoch = composeEpoch();
    const event = { ...fields, groupId, contentLanguage: language };
    const res = await sendKey.send(event, (key) => createEvent(client, event, key));
    // Signed out meanwhile: what became of it is no news for the next account.
    if (epoch !== composeEpoch()) return;
    if (!res.ok) {
      creating.current = false;
      if (!open.current) {
        if (isLostAnswer(res.code)) onUnsure();
        return;
      }
      setBusy(false);
      // The server's checks match the form's but for an event already over or an unknown zone.
      if (res.code === 'invalid') return setFormError(term('screens.eventNew.errors.invalid'));
      if (res.code !== 'forbidden') return setFormError(res.code);
      // The group may be gone since the list was read.
      setFormError(term('screens.compose.errors.forbidden'));
      return setLoads((n) => n + 1);
    }
    onCreated(res.value);
    if (!open.current) return;
    if (res.value.state === 'held') setHeld(res.value);
    else onOpen(res.value.postId);
  }

  if (held) {
    const reason = heldReasonKey(held);
    const status = contentStatusKey(held);
    return (
      <View className="gap-4">
        <Text accessibilityRole="alert" accessibilityLiveRegion="polite">
          {reason && status ? `${t(reason)} ${t(status)}` : ''}
        </Text>
        <Button
          label={term('screens.eventNew.open')}
          onPress={() => onOpen(held.postId)}
          className="self-start"
        />
      </View>
    );
  }

  const shown = messages(errors);
  // The props every text field shares: its label, value, error, and no typing while saving.
  const field = (name: TextField) => ({
    label: term(LABELS[name]),
    value: draft[name],
    onChangeText: (value: string) => set({ [name]: value }),
    editable: !busy,
    error: shown[name],
  });
  const fields = Object.fromEntries(
    (Object.keys(LABELS) as TextField[]).map((name) => [name, field(name)]),
  ) as Record<TextField, ReturnType<typeof field>>;
  const nextDay = endsNextDay(draft);
  const shownZones = zoneSearch === null ? [] : filterZones(zones, zoneSearch, ZONES_SHOWN);
  return (
    <>
      <Input {...fields.title} />
      <Input
        {...fields.date}
        placeholder={t('screens.eventNew.datePlaceholder')}
        accessibilityHint={t('screens.eventNew.datePlaceholder')}
        keyboardType={DIGITS}
      />
      {TIMES.map((name) => (
        <Input
          key={name}
          {...fields[name]}
          placeholder={t('screens.eventNew.timePlaceholder')}
          accessibilityHint={t('screens.eventNew.timePlaceholder')}
          keyboardType={DIGITS}
        />
      ))}
      {nextDay ? <NextDayNote day={nextDay} /> : null}

      <View className="gap-2">
        <Text>{t('screens.eventNew.zone', { zone: draft.timeZone })}</Text>
        <Button
          variant="secondary"
          label={term('screens.eventNew.changeZone')}
          disabled={busy}
          accessibilityState={{ disabled: busy, expanded: zoneSearch !== null }}
          onPress={() => setZoneSearch((s) => (s === null ? '' : null))}
          className="self-start"
        />
        {zoneSearch === null ? null : (
          <>
            <Input
              label={term('screens.eventNew.searchZone')}
              value={zoneSearch}
              onChangeText={setZoneSearch}
              autoCapitalize="none"
              autoCorrect={false}
            />
            <View
              className="flex-row flex-wrap gap-2"
              accessibilityRole="radiogroup"
              accessibilityLabel={t('screens.eventNew.changeZone')}
            >
              {shownZones.map((zone) => (
                <Chip
                  key={zone}
                  role="radio"
                  label={zone}
                  selected={draft.timeZone === zone}
                  onPress={() => {
                    set({ timeZone: zone });
                    setZoneSearch(null);
                  }}
                />
              ))}
            </View>
            {shownZones.length === 0 ? (
              <Text tone="muted">{t('screens.eventNew.noZone')}</Text>
            ) : null}
          </>
        )}
      </View>

      <Choices label={term('screens.eventNew.where')}>
        {(Object.keys(MODE_KEYS) as EventDraft['mode'][]).map((mode) => (
          <Chip
            key={mode}
            role="radio"
            disabled={busy}
            label={term(MODE_KEYS[mode])}
            selected={draft.mode === mode}
            onPress={() => set({ mode })}
          />
        ))}
      </Choices>
      {draft.mode === 'in_person' ? (
        <Input {...fields.place} />
      ) : (
        <Input {...fields.onlineUrl} autoCapitalize="none" autoCorrect={false} inputMode="url" />
      )}
      <Input {...fields.description} multiline textAlignVertical="top" className="min-h-24" />

      <Choices label={term('screens.compose.postTo')}>
        <Chip
          role="radio"
          disabled={busy}
          label={term('screens.compose.everyone')}
          selected={groupId === null}
          onPress={() => setGroupId(null)}
        />
        {(groups?.list ?? []).map((g) => (
          <Chip
            key={g.id}
            role="radio"
            disabled={busy}
            label={
              g.visibility === 'private'
                ? term('screens.compose.privateGroup', { name: g.name })
                : g.name
            }
            selected={groupId === g.id}
            onPress={() => setGroupId(g.id)}
          />
        ))}
      </Choices>
      {groupGone ? <Alert>{t('screens.compose.groupGone')}</Alert> : null}
      {groups?.error ? (
        <View className="gap-2">
          <Text tone="muted">{t('screens.compose.groupsError')}</Text>
          <Button
            variant="secondary"
            label={term('app.error.retry')}
            onPress={() => setLoads((n) => n + 1)}
            className="self-start"
          />
        </View>
      ) : null}

      <Choices label={term('screens.compose.language')}>
        {CONTENT_LANGUAGES.map((code) => (
          <Chip
            key={code}
            role="radio"
            disabled={busy}
            label={term(CONTENT_LANGUAGE_KEYS[code])}
            selected={language === code}
            onPress={() => setLanguage(code)}
          />
        ))}
      </Choices>

      {formError ? (
        <Alert>
          {typeof formError === 'string' ? errorText(formError) : <ShownText value={formError} />}
        </Alert>
      ) : null}
      <Button
        label={term(busy ? 'screens.eventNew.creating' : 'screens.eventNew.create')}
        accessibilityLabel={t('screens.eventNew.create')}
        disabled={busy || groupGone || groupUnread}
        onPress={() => void create()}
        className="w-full"
      />
    </>
  );
}

export function NewEvent({ client, onCancel, ...props }: Props) {
  return (
    <SafeAreaView className="flex-1 bg-background dark:bg-background-dark">
      <ScreenTop
        title={term('screens.eventNew.title')}
        action={{ label: term('screens.eventNew.cancel'), onPress: onCancel }}
      />
      <FormScroll testID="event-new-scroll" contentContainerClassName="gap-5 px-4 pb-10 pt-3">
        {client ? (
          <Form client={client} {...props} />
        ) : (
          <Text tone="muted">{errorText('unavailable')}</Text>
        )}
      </FormScroll>
    </SafeAreaView>
  );
}
