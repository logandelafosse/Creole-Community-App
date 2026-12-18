// A member's or page's profile (K42): who they are, follow counts, Follow or
// Edit, Message (waiting for messaging), the mute and block menu, their posts
// (K54), and a groups section that waits for that module. The action buttons wait
// until the caller's own profile is known, so their own page never offers Follow.
import { getActor, type Actor } from '@kv/actors';
import { ActorHeader } from '@kv/actors/native';
import {
  block,
  follow,
  getFollowCounts,
  getRelationship,
  mute,
  NO_RELATIONSHIP,
  unblock,
  unfollow,
  unmute,
  type FollowCounts as Counts,
  type Relationship,
} from '@kv/graph';
import { ActorMenu, FollowButton, FollowCounts } from '@kv/graph/native';
import type { Client, Result } from '@kv/kernel';
import { errorText, shownLabel, t, term, type TermRef } from '@kv/localization';
import { ShownText } from '@kv/localization/native';
import { ReportSheet } from '@kv/moderation/native';
import { Button, Card, EmptyState, ErrorState, Text } from '@kv/ui/native';
import { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, View } from 'react-native';

import { ProfilePosts } from './ProfilePosts';

import { useAvatarUrls } from '@/media/avatars';
import { loadMyProfile, myProfile, useMyProfile } from '@/profile/store';

type Props = {
  client: Client | null;
  actorId: string;
  onFollowers: () => void;
  onFollowing: () => void;
  onEdit: () => void;
  onOpenPost: (id: string) => void;
};

type Loaded = { actor: Actor; counts: Counts; relationship: Relationship };

type State =
  | { kind: 'loading' }
  | { kind: 'unavailable' }
  | { kind: 'error'; code: string }
  | ({ kind: 'ready' } & Loaded);

/** A section of the profile whose module doesn't exist yet. */
function Soon({ title, body }: { title: TermRef; body: TermRef }) {
  return (
    <Card className="gap-1">
      <Text variant="title" accessibilityRole="header" accessibilityLabel={shownLabel(title)}>
        <ShownText value={title} />
      </Text>
      <Text tone="muted" accessibilityLabel={shownLabel(body)}>
        <ShownText value={body} />
      </Text>
    </Card>
  );
}

async function load(client: Client, actorId: string): Promise<State> {
  const [actor, counts, relationship] = await Promise.all([
    getActor(client, actorId),
    getFollowCounts(client, actorId),
    getRelationship(client, actorId),
  ]);
  for (const res of [actor, counts, relationship] as Result<unknown>[]) {
    if (!res.ok)
      return res.code === 'not_found' ? { kind: 'unavailable' } : { kind: 'error', code: res.code };
  }
  if (!actor.ok || !counts.ok || !relationship.ok) return { kind: 'error', code: 'unavailable' };
  return {
    kind: 'ready',
    actor: actor.value,
    counts: counts.value,
    relationship: relationship.value,
  };
}

export function ProfileView({
  client,
  actorId,
  onFollowers,
  onFollowing,
  onEdit,
  onOpenPost,
}: Props) {
  const [state, setState] = useState<State>({ kind: 'loading' });
  // Set when the caller blocks from this screen, so they can undo it here.
  const [blockedHere, setBlockedHere] = useState(false);
  const [busy, setBusy] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  // After a report, the menu can open straight at the Block or Mute question.
  const [ask, setAsk] = useState<'block' | 'mute' | null>(null);
  const [reportOpen, setReportOpen] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const me = useMyProfile();
  // Set when reading the caller's own profile fails; the actions stay hidden.
  const [meError, setMeError] = useState<string | null>(null);
  const photo = useAvatarUrls(client, state.kind === 'ready' ? [state.actor.avatarMediaId] : []);

  // Bumped to read the profile again (retry, unblock).
  const [attempt, setAttempt] = useState(0);
  const reload = useCallback(() => {
    setState({ kind: 'loading' });
    setMeError(null);
    setAttempt((a) => a + 1);
  }, []);

  useEffect(() => {
    if (!client) return;
    let live = true;
    void load(client, actorId).then((next) => {
      if (live) setState(next);
    });
    if (myProfile() === null) {
      void loadMyProfile(client).then((code) => {
        if (live && code) setMeError(code);
      });
    }
    return () => {
      live = false;
    };
  }, [client, actorId, attempt]);

  if (!client) return <Text tone="muted">{errorText('unavailable')}</Text>;

  // Applies a change at once, sends it, and puts it back if the server says no.
  const act = async (
    send: (c: Client, id: string) => Promise<Result<null>>,
    change: (s: Loaded) => Loaded,
  ) => {
    if (state.kind !== 'ready') return;
    const before = state;
    setBusy(true);
    setActionError(null);
    setState({ ...before, ...change(before) });
    const res = await send(client, actorId);
    setBusy(false);
    if (!res.ok) {
      setState(before);
      setActionError(errorText(res.code));
    }
    return res.ok;
  };

  // Every way the menu closes also drops a pending question, so the next
  // More opens the plain menu.
  const closeMenu = () => {
    setMenuOpen(false);
    setAsk(null);
  };

  const doUnblock = async () => {
    setBusy(true);
    setActionError(null);
    const res = await unblock(client, actorId);
    setBusy(false);
    if (!res.ok) return setActionError(errorText(res.code));
    setBlockedHere(false);
    reload();
  };

  if (blockedHere) {
    return (
      <View className="gap-3">
        <EmptyState title={term('screens.actor.unavailableTitle')} />
        <Button
          testID="profile-unblock"
          variant="secondary"
          label={term('graph.unblock')}
          disabled={busy}
          onPress={() => void doUnblock()}
        />
        {actionError ? (
          <Text tone="destructive" accessibilityRole="alert">
            {actionError}
          </Text>
        ) : null}
      </View>
    );
  }

  if (state.kind === 'loading') return <ActivityIndicator accessibilityLabel={t('app.loading')} />;
  if (state.kind === 'unavailable') {
    return (
      <EmptyState
        title={term('screens.actor.unavailableTitle')}
        body={term('screens.actor.unavailableBody')}
      />
    );
  }
  if (state.kind === 'error') {
    return (
      <ErrorState
        title={errorText(state.code)}
        retryLabel={term('app.error.retry')}
        onRetry={reload}
      />
    );
  }

  const { actor, counts, relationship } = state;
  const name = actor.name ?? t('profile.noName');
  const mine = me !== null && me.actorId === actor.id;

  return (
    <View className="gap-4">
      <ActorHeader
        actor={actor}
        avatarUri={actor.avatarMediaId ? photo(actor.avatarMediaId) : null}
      >
        <FollowCounts counts={counts} onFollowers={onFollowers} onFollowing={onFollowing} />
      </ActorHeader>
      {me === null ? (
        meError ? (
          <View className="gap-2">
            <Text tone="destructive" accessibilityRole="alert">
              {errorText(meError)}
            </Text>
            <Button
              testID="profile-retry"
              variant="secondary"
              label={term('app.error.retry')}
              onPress={reload}
            />
          </View>
        ) : null
      ) : mine ? (
        <Button testID="profile-edit" label={term('screens.actor.edit')} onPress={onEdit} />
      ) : (
        <View className="gap-2">
          <FollowButton
            relationship={relationship}
            busy={busy}
            onFollow={() =>
              void act(follow, (s) => ({
                ...s,
                relationship: { ...s.relationship, following: true },
                counts: { ...s.counts, followers: s.counts.followers + 1 },
              }))
            }
            onUnfollow={() =>
              void act(unfollow, (s) => ({
                ...s,
                relationship: { ...s.relationship, following: false },
                counts: { ...s.counts, followers: Math.max(0, s.counts.followers - 1) },
              }))
            }
          />
          <Button
            testID="profile-message"
            variant="secondary"
            label={term('screens.actor.message')}
            disabled
            onPress={() => undefined}
          />
          <Text
            variant="caption"
            tone="muted"
            className="text-center"
            accessibilityLabel={shownLabel(term('screens.actor.messageSoon'))}
          >
            <ShownText value={term('screens.actor.messageSoon')} />
          </Text>
          <Button
            testID="profile-more"
            variant="ghost"
            label={term('screens.actor.moreShort')}
            accessibilityLabel={t('screens.actor.more', { name })}
            onPress={() => setMenuOpen(true)}
          />
        </View>
      )}
      {actionError ? (
        <Text tone="destructive" accessibilityRole="alert">
          {actionError}
        </Text>
      ) : null}
      <ProfilePosts client={client} actorId={actor.id} onOpenPost={onOpenPost} />
      <Soon title={term('screens.actor.groupsTitle')} body={term('screens.actor.groupsSoon')} />
      <ReportSheet
        open={reportOpen}
        onOpenChange={setReportOpen}
        client={client}
        subjectType="profile"
        subjectId={actor.id}
        after={
          relationship.blocking ? null : (
            <View className="gap-2">
              {relationship.muting ? null : (
                <Button
                  testID="report-then-mute"
                  variant="secondary"
                  label={term('screens.actor.muteNamed', { name })}
                  onPress={() => {
                    setReportOpen(false);
                    setAsk('mute');
                    setMenuOpen(true);
                  }}
                />
              )}
              <Button
                testID="report-then-block"
                variant="destructive"
                label={term('screens.actor.blockNamed', { name })}
                onPress={() => {
                  setReportOpen(false);
                  setAsk('block');
                  setMenuOpen(true);
                }}
              />
            </View>
          )
        }
      />
      <ActorMenu
        open={menuOpen}
        onOpenChange={(next) => (next ? setMenuOpen(true) : closeMenu())}
        ask={ask}
        onReport={() => setReportOpen(true)}
        name={name}
        relationship={relationship}
        busy={busy}
        onMute={() =>
          void act(mute, (s) => ({ ...s, relationship: { ...s.relationship, muting: true } }))
        }
        onUnmute={() =>
          void act(unmute, (s) => ({ ...s, relationship: { ...s.relationship, muting: false } }))
        }
        onBlock={() => {
          closeMenu();
          void act(block, (s) => ({
            ...s,
            relationship: { ...NO_RELATIONSHIP, blocking: true },
          })).then((done) => {
            if (done) setBlockedHere(true);
          });
        }}
        onUnblock={() => {
          closeMenu();
          void doUnblock();
        }}
      />
    </View>
  );
}
