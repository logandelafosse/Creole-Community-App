// What was reported or held (K88), from an evidence snapshot of the case, so it still shows after the subject is deleted. Each subject type's
// snapshot_fn sets the shape: post (0019), comment (0020), profile (0016),
// message (0036: the reported message and up to five before it).
import type { Json } from '@kv/kernel';
import { t, term, type TermRef } from '@kv/localization';
import { Button, Card, Text } from '@kv/ui/native';
import type { ReactNode } from 'react';
import { View } from 'react-native';

import type { SubjectType } from '../index';

type Obj = { [key: string]: Json | undefined };
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const str = (v: unknown): string | null => (typeof v === 'string' && v !== '' ? v : null);

export type EvidenceProps = {
  subjectType: SubjectType;
  /** One snapshot of the case; null when the subject was already gone. */
  snapshot: Json | null;
  onOpenActor: (actorId: string) => void;
  /** Draws the photos the snapshot names; without it only their number shows. */
  renderPhotos?: (ids: string[]) => ReactNode;
};

/** The photos a snapshot names: a post's, or a profile's (moderation.snapshot_photos). */
function photosOf(s: Obj): string[] {
  const post = Array.isArray(s.photo_media_ids) ? s.photo_media_ids : [];
  return [...post, s.avatar_media_id].flatMap((id) => str(id) ?? []);
}

function Photos({ ids, render }: { ids: string[]; render: EvidenceProps['renderPhotos'] }) {
  if (ids.length === 0) return null;
  return (
    <>
      <Text tone="muted">{t('moderation.case.photos', { n: ids.length })}</Text>
      {render?.(ids)}
    </>
  );
}

function Line({ value }: { value: string | null }) {
  return value ? <Text>{value}</Text> : null;
}

/** What the profile said its owner does for work: codes from actors' list, named by the catalog. */
function workOf(s: Obj): string | null {
  const codes = Array.isArray(s.professions) ? s.professions.flatMap((p) => str(p) ?? []) : [];
  return codes.map((code) => t(`profile.professions.${code as 'nurse'}`)).join(', ') || null;
}

type OpenProps = { id: string | null; label: TermRef; onOpen: (id: string) => void };

function OpenActor({ id, label, onOpen }: OpenProps) {
  if (!id) return null;
  return <Button variant="ghost" className="self-start" label={label} onPress={() => onOpen(id)} />;
}

function Messages({ snap }: { snap: Obj }) {
  const reported = str(snap.message_id);
  const list = Array.isArray(snap.messages) ? snap.messages.filter(isObj) : [];
  return (
    <View className="gap-2">
      {list.map((m) => {
        const mine = str(m.message_id) === reported;
        const label = t(
          mine ? 'moderation.case.reportedMessage' : 'moderation.case.earlierMessage',
        );
        const text = str(m.text) ?? '';
        return (
          <View
            key={str(m.message_id) ?? text}
            accessible
            accessibilityLabel={`${label}: ${text}`}
            className={
              mine
                ? 'rounded-row bg-destructive-soft dark:bg-destructive-soft-dark gap-1 p-3'
                : 'rounded-row bg-muted dark:bg-muted-dark gap-1 p-3'
            }
          >
            <Text variant="caption" tone={mine ? 'default' : 'muted'}>
              {label}
            </Text>
            <Text>{text}</Text>
          </View>
        );
      })}
    </View>
  );
}

export function Evidence({ subjectType, snapshot, onOpenActor, renderPhotos }: EvidenceProps) {
  if (!isObj(snapshot)) {
    return (
      <Card>
        <Text tone="muted">{t('moderation.case.noEvidence')}</Text>
      </Card>
    );
  }
  const s = snapshot;
  const photos = <Photos ids={photosOf(s)} render={renderPhotos} />;
  const link = str(s.link_url);
  return (
    <Card>
      {subjectType === 'profile' ? (
        <>
          <Text variant="title">{str(s.display_name) ?? ''}</Text>
          <Line value={workOf(s)} />
          <Line value={str(s.bio)} />
          <Line value={str(s.place)} />
          {photos}
          <OpenActor
            id={str(s.actor_id)}
            label={term('moderation.case.openProfile')}
            onOpen={onOpenActor}
          />
        </>
      ) : subjectType === 'message' ? (
        <Messages snap={s} />
      ) : (
        <>
          <Line value={str(s.text)} />
          {photos}
          {link ? <Text tone="muted">{t('moderation.case.link', { url: link })}</Text> : null}
          <OpenActor
            id={str(s.author_actor_id)}
            label={term('moderation.case.openAuthor')}
            onOpen={onOpenActor}
          />
        </>
      )}
    </Card>
  );
}
