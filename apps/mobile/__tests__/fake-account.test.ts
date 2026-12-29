import { getActor, getMyProfile, listMyActors, updateMyProfile, draftOf } from '@kv/actors';
import {
  addComment,
  createPost,
  deleteComment,
  editPost,
  getPost,
  listComments,
  shareLink,
  unfurlLink,
} from '@kv/content';
import {
  canCreateGroup,
  createGroup,
  decideJoinRequest,
  getGroup,
  join,
  listActorGroups,
  listGroupMembers,
  listJoinRequests,
  listPostableGroups,
  removeMember,
  searchGroups,
  setOrganizer,
} from '@kv/groups';
import { uploadPhoto } from '@kv/media';
import { getEvent, listEvents, setGoing } from '@kv/events';
import {
  acceptRules,
  cancelDeletion,
  getGate,
  getRules,
  redeemInvite,
  requestDeletion,
  requestEmailCode,
  signOut,
  submitAgeCheck,
  verifyEmailCode,
} from '@kv/identity';
import { finishSuggestions, getSuggestions, getTimeline, suggestionsDue } from '@kv/feed';
import {
  block,
  follow,
  getFollowCounts,
  getRelationship,
  listBlocked,
  listFollowing,
  listMuted,
  mute,
  unblock,
  unmute,
} from '@kv/graph';
import { report } from '@kv/moderation';
import { listArticles, listSections } from '@kv/sources';
import {
  editFeedback,
  getFeedbackQuota,
  feedbackRequest,
  getFeedbackMemberCode,
  getFeedbackSettings,
  newFeedback,
  sendFeedback,
  type FeedbackEnv,
  type WaitingItem,
} from '@kv/feedback';
import {
  canMessage,
  createGroupChat,
  getGroupChatMax,
  getMessagePolicy,
  leaveConversation,
  listChatPeople,
  listConversations,
  listMessages,
  markRead,
  openDirect,
  send,
  setMessagePolicy,
} from '@kv/messaging';
import { getPreferences, listNotifications, markSeen, setPreference } from '@kv/notifications';
import { setUiLanguage } from '@kv/localization';
import { waitFor } from '@testing-library/react-native';
import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';

import {
  createFakeAccountClient,
  FAKE_ACCOUNT_CLIENT_MARKER,
  FAKE_EMAIL_CODE,
  FAKE_INVITE_CODE,
  FAKE_MEMBER_CODE,
  FAKE_OFFLINE_MARKER,
  FAKE_POST_IDS,
  FAKE_SECOND_EMAIL,
} from '@/fakeAccount';
import { createGateController } from '@/gate/controller';

import { memoryLanguageStore } from '../test-utils/gateFakes';

afterEach(() => {
  setUiLanguage('en');
  delete process.env.EXPO_PUBLIC_FAKE_ACCOUNT;
});

const NOW = () => new Date(2026, 11, 15);

// The smallest JPEG uploadPhoto accepts: start and end of image.
const jpeg = () => ({ bytes: new Uint8Array([0xff, 0xd8, 0xff, 0xd9]), width: 1, height: 1 });
const photoOf = () => ({ feed: jpeg(), thumb: jpeg() });

/** Signs in by email code, as the device flows do. */
async function signIn(client: ReturnType<typeof createFakeAccountClient>, email: string) {
  const sent = await requestEmailCode(client, email);
  if (sent.ok) await verifyEmailCode(client, sent.value.email, FAKE_EMAIL_CODE, sent.value.sentAt);
}

/** A fake account signed in and through the gate's server steps. */
async function activeClient() {
  const client = createFakeAccountClient(NOW);
  await signIn(client, 'tester@example.com');
  expect(await getSuggestions(client)).toEqual({ ok: false, code: 'not_active' });
  await submitAgeCheck(client, { year: 1990, month: 4 }, 'unknown');
  await redeemInvite(client, FAKE_INVITE_CODE);
  await acceptRules(client, 1);
  return client;
}

describe('fake account client', () => {
  test('walks one account through the gate the way the device flow does', async () => {
    const client = createFakeAccountClient(NOW);
    const gate = createGateController({ client, languageStore: memoryLanguageStore().store });
    gate.start();
    await waitFor(() => expect(gate.decision()).toEqual({ kind: 'step', step: '/language' }));
    gate.chooseLanguage();
    expect(gate.decision()).toEqual({ kind: 'step', step: '/sign-in' });

    const sent = await requestEmailCode(client, 'tester@example.com');
    if (!sent.ok) throw new Error(sent.code);
    expect((await verifyEmailCode(client, sent.value.email, '123456', sent.value.sentAt)).ok).toBe(
      false,
    );
    await verifyEmailCode(client, sent.value.email, FAKE_EMAIL_CODE, sent.value.sentAt);
    await waitFor(() => expect(gate.decision()).toEqual({ kind: 'step', step: '/age' }));

    expect(await submitAgeCheck(client, { year: 1990, month: 4 }, 'unknown')).toEqual({
      ok: true,
      value: 'pending_invite',
    });
    expect(await redeemInvite(client, 'WRONG')).toEqual({ ok: false, code: 'invite_invalid' });
    expect(await redeemInvite(client, FAKE_INVITE_CODE)).toEqual({
      ok: true,
      value: 'pending_rules',
    });
    const rules = await getRules(client, 'en');
    if (!rules.ok) throw new Error(rules.code);
    expect(await acceptRules(client, rules.value.version)).toEqual({ ok: true, value: 'active' });
    await gate.refresh();
    expect(gate.decision()).toEqual({ kind: 'step', step: '/profile' });

    const saved = await updateMyProfile(client, null, { ...draftOf(null), displayName: 'Tester' });
    expect(saved).toEqual({ ok: true, value: expect.objectContaining({ displayName: 'Tester' }) });
    gate.finishProfile();
    expect(gate.decision()).toEqual({ kind: 'step', step: '/suggestions' });

    expect(await finishSuggestions(client)).toEqual({ ok: true, value: null });
    gate.finishSuggestions();
    expect(gate.decision()).toEqual({ kind: 'app' });
    expect(await suggestionsDue(client)).toEqual({ ok: true, value: false });
  });

  test('suggests an English sample page and group, followed or joined with one tap', async () => {
    const client = await activeClient();
    const before = await getSuggestions(client);
    expect(
      before.ok &&
        before.value.map((s) =>
          s.kind === 'page' ? [s.name, s.following] : [s.group.name, s.membership],
        ),
    ).toEqual([
      ['Sample Page', false],
      ['Sample Private Group', 'none'],
    ]);
    expect(await follow(client, 'fake-page')).toEqual({ ok: true, value: null });
    expect(await join(client, 'fake-private')).toEqual({ ok: true, value: 'requested' });
    const after = await getSuggestions(client);
    expect(
      after.ok && after.value.map((s) => (s.kind === 'page' ? s.following : s.membership)),
    ).toEqual([true, 'requested']);
  });

  test('someone under 18 is closed out; the birthday month counts as 18', async () => {
    const client = createFakeAccountClient(NOW);
    const young = createFakeAccountClient(NOW);
    for (const c of [client, young]) {
      const sent = await requestEmailCode(c, 'tester@example.com');
      if (sent.ok) await verifyEmailCode(c, sent.value.email, FAKE_EMAIL_CODE, sent.value.sentAt);
    }
    expect(await submitAgeCheck(client, { year: 2008, month: 12 }, 'unknown')).toEqual({
      ok: true,
      value: 'pending_invite',
    });
    expect(await submitAgeCheck(young, { year: 2009, month: 1 }, 'unknown')).toEqual({
      ok: true,
      value: 'age_ineligible',
    });
  });

  test('gives an active account a few sample posts on Everyone and none on Following', async () => {
    const client = createFakeAccountClient(NOW);
    const sent = await requestEmailCode(client, 'tester@example.com');
    if (sent.ok)
      await verifyEmailCode(client, sent.value.email, FAKE_EMAIL_CODE, sent.value.sentAt);
    expect(await getTimeline(client, 'everyone')).toEqual({ ok: false, code: 'not_active' });
    await submitAgeCheck(client, { year: 1990, month: 4 }, 'unknown');
    await redeemInvite(client, FAKE_INVITE_CODE);
    await acceptRules(client, 1);
    const everyone = await getTimeline(client, 'everyone');
    if (!everyone.ok) throw new Error(everyone.code);
    expect(everyone.value.items.map((i) => i.author.kind)).toEqual(['member', 'page', 'member']);
    // The News tab: stories in both languages, in English alone and in Kouri-Vini alone.
    const news = await listArticles(client);
    expect(news.ok && news.value.items.map((a) => Object.keys(a.versions).sort())).toEqual([
      ['en', 'lou'],
      ['en', 'lou'],
      ['en'],
      ['lou'],
    ]);
    const sections = await listSections(client);
    expect(sections.ok && sections.value.map((s) => s.code)).toEqual(['news']);
    expect(await getTimeline(client, 'following')).toEqual({
      ok: true,
      value: { items: [], nextCursor: null },
    });
  });

  test('lets an active account write a post that then shows first on Everyone', async () => {
    const client = createFakeAccountClient(NOW);
    const sent = await requestEmailCode(client, 'tester@example.com');
    if (sent.ok)
      await verifyEmailCode(client, sent.value.email, FAKE_EMAIL_CODE, sent.value.sentAt);
    await submitAgeCheck(client, { year: 1990, month: 4 }, 'unknown');
    await redeemInvite(client, FAKE_INVITE_CODE);
    await acceptRules(client, 1);
    await updateMyProfile(client, null, { ...draftOf(null), displayName: 'Tester' });

    expect(await listMyActors(client)).toEqual({
      ok: true,
      value: [{ id: 'fake-actor', kind: 'member', name: 'Tester', avatarMediaId: null }],
    });
    const groups = await listPostableGroups(client);
    expect(groups.ok && groups.value.map((g) => g.name)).toEqual(['Sample Group', 'Sample Club']);
    const photo = await uploadPhoto(client, 'post', photoOf(), () => 'fake-media');
    expect(photo).toEqual({ ok: true, value: 'fake-media' });
    expect(await unfurlLink(client, 'https://example.com')).toEqual({ ok: true, value: null });

    const created = await createPost(client, {
      actingAs: 'fake-actor',
      contentLanguage: 'en',
      text: 'Hello from the device test.',
      photoIds: ['fake-media'],
    });
    expect(created).toEqual({
      ok: true,
      value: { id: '00000000-0000-4000-8100-000000000001', state: 'published', reason: null },
    });
    const everyone = await getTimeline(client, 'everyone');
    if (!everyone.ok) throw new Error(everyone.code);
    expect(everyone.value.items[0]).toMatchObject({
      text: 'Hello from the device test.',
      mine: true,
      photoMediaIds: ['fake-media'],
      author: { name: 'Tester' },
    });
    expect(
      await createPost(client, { actingAs: 'someone-else', contentLanguage: 'en', text: 'x' }),
    ).toEqual({ ok: false, code: 'forbidden' });
    // The post opens on its own screen, too.
    const opened = await getPost(client, '00000000-0000-4000-8100-000000000001');
    expect(opened.ok && opened.value.available && opened.value.post.text).toBe(
      'Hello from the device test.',
    );
    // My post can be changed, its language too; a sample post is not mine to edit.
    const mine = '00000000-0000-4000-8100-000000000001';
    expect((await editPost(client, mine, { contentLanguage: 'es' })).ok).toBe(true);
    const edited = await getTimeline(client, 'everyone');
    expect(edited.ok && edited.value.items[0]).toMatchObject({
      text: 'Hello from the device test.',
      contentLanguage: 'es',
      editedAt: NOW().toISOString(),
    });
    expect(await editPost(client, FAKE_POST_IDS[0], { contentLanguage: 'es' })).toEqual({
      ok: false,
      code: 'not_found',
    });
    // Post ids are UUIDs, so Share builds a link for the sample posts and mine.
    for (const id of ['00000000-0000-4000-8100-000000000001', ...FAKE_POST_IDS]) {
      expect(await shareLink(client, id)).toEqual({
        ok: true,
        value: `https://links.nouzot.app/p/${id}`,
      });
    }
  });

  test('opens a sample post with English comments, takes a comment and deletes it', async () => {
    const client = createFakeAccountClient(NOW);
    const sent = await requestEmailCode(client, 'tester@example.com');
    if (sent.ok)
      await verifyEmailCode(client, sent.value.email, FAKE_EMAIL_CODE, sent.value.sentAt);
    await submitAgeCheck(client, { year: 1990, month: 4 }, 'unknown');
    await redeemInvite(client, FAKE_INVITE_CODE);
    expect(await deleteComment(client, 'fake-comment-1')).toEqual({
      ok: false,
      code: 'not_active',
    });
    await acceptRules(client, 1);

    const post = await getPost(client, FAKE_POST_IDS[0]);
    expect(post.ok && post.value.available && post.value.post.commentCount).toBe(2);
    expect(post.ok && post.value.available && post.value.post.author.name).toBe('Sample Member');
    expect(await getPost(client, 'nope')).toEqual({
      ok: true,
      value: { available: false, reason: 'gone' },
    });
    const first = await listComments(client, FAKE_POST_IDS[0]);
    expect(first.ok && first.value.items.map((c) => c.author.name)).toEqual([
      'Sample Member',
      'Sample Member',
    ]);
    const page = await getActor(client, 'fake-page');
    expect(page.ok && page.value.name).toBe('Sample Page');
    const me = await listMyActors(client);
    expect(me.ok && me.value.map((a) => a.id)).toEqual(['fake-actor']);

    const added = await addComment(client, {
      postId: FAKE_POST_IDS[0],
      text: 'Test comment',
      actingAs: 'fake-actor',
    });
    if (!added.ok) throw new Error(added.code);
    const after = await listComments(client, FAKE_POST_IDS[0]);
    expect(after.ok && after.value.items.at(-1)).toMatchObject({
      text: 'Test comment',
      mine: true,
      author: { actorId: 'fake-actor', kind: 'member' },
    });
    expect(await deleteComment(client, 'fake-comment-1')).toEqual({
      ok: false,
      code: 'not_found',
    });
    expect(await deleteComment(client, added.value.id)).toEqual({ ok: true, value: null });
  });

  test('lists sample groups, opens one with its posts and members, and asks to join another', async () => {
    const client = createFakeAccountClient(NOW);
    const sent = await requestEmailCode(client, 'tester@example.com');
    if (sent.ok)
      await verifyEmailCode(client, sent.value.email, FAKE_EMAIL_CODE, sent.value.sentAt);
    expect(await searchGroups(client, '')).toEqual({ ok: false, code: 'not_active' });
    await submitAgeCheck(client, { year: 1990, month: 4 }, 'unknown');
    await redeemInvite(client, FAKE_INVITE_CODE);
    await acceptRules(client, 1);

    const all = await searchGroups(client, '');
    expect(all.ok && all.value.items.map((g) => [g.name, g.myRole])).toEqual([
      ['Sample Group', 'member'],
      ['Sample Private Group', null],
      ['Sample Club', 'owner'],
      ['Sample Open Group', null],
    ]);
    const found = await searchGroups(client, 'private');
    expect(found.ok && found.value.items.map((g) => g.id)).toEqual(['fake-private']);

    const group = await getGroup(client, 'fake-group');
    expect(group.ok && group.value.may).toEqual({
      read: true,
      post: true,
      join: false,
      leave: true,
      seeMembers: true,
    });
    const posts = await getTimeline(client, 'group', 'fake-group');
    expect(posts.ok && posts.value.items.length).toBeGreaterThan(0);
    const members = await listGroupMembers(client, 'fake-group');
    expect(members.ok && members.value.items.map((m) => m.role)).toEqual(['owner', 'member']);

    expect(await join(client, 'fake-private')).toEqual({ ok: true, value: 'requested' });
    const priv = await getGroup(client, 'fake-private');
    expect(priv.ok && [priv.value.membership, priv.value.may.read]).toEqual(['requested', false]);
    expect(await listGroupMembers(client, 'fake-private')).toEqual({
      ok: false,
      code: 'forbidden',
    });
    expect(await getGroup(client, 'nope')).toEqual({ ok: false, code: 'not_found' });
    const theirs = await listActorGroups(client, 'fake-member');
    expect(theirs.ok && theirs.value.map((g) => g.id)).toEqual(['fake-group', 'fake-club']);
  });

  test('manages Sample Club: approves the request, names an organizer, removes a member', async () => {
    const client = createFakeAccountClient(NOW);
    const sent = await requestEmailCode(client, 'tester@example.com');
    if (sent.ok)
      await verifyEmailCode(client, sent.value.email, FAKE_EMAIL_CODE, sent.value.sentAt);
    expect(await listJoinRequests(client, 'fake-club')).toEqual({ ok: false, code: 'not_active' });
    await submitAgeCheck(client, { year: 1990, month: 4 }, 'unknown');
    await redeemInvite(client, FAKE_INVITE_CODE);
    await acceptRules(client, 1);

    const club = await getGroup(client, 'fake-club');
    expect(club.ok && [club.value.myRole, club.value.memberCount]).toEqual(['owner', 2]);
    expect(await listJoinRequests(client, 'fake-group')).toEqual({ ok: false, code: 'forbidden' });
    const asks = await listJoinRequests(client, 'fake-club');
    if (!asks.ok) throw new Error(asks.code);
    expect(asks.value.map((r) => r.name)).toEqual(['Sample Requester']);
    expect(await decideJoinRequest(client, asks.value[0]!.id, true)).toEqual({
      ok: true,
      value: null,
    });
    expect(await listJoinRequests(client, 'fake-club')).toEqual({ ok: true, value: [] });

    expect(await setOrganizer(client, 'fake-club', 'fake-member', true)).toEqual({
      ok: true,
      value: null,
    });
    expect(await removeMember(client, 'fake-club', 'fake-actor')).toEqual({
      ok: false,
      code: 'owner_role_fixed',
    });
    expect(await removeMember(client, 'fake-club', 'fake-requester')).toEqual({
      ok: true,
      value: null,
    });
    const members = await listGroupMembers(client, 'fake-club');
    expect(members.ok && members.value.items.map((m) => [m.name, m.role])).toEqual([
      [null, 'owner'],
      ['Sample Member', 'organizer'],
    ]);
    expect(await removeMember(client, 'fake-club', 'fake-member')).toEqual({
      ok: true,
      value: null,
    });
    const theirs = await listActorGroups(client, 'fake-member');
    expect(theirs.ok && theirs.value.map((g) => g.id)).toEqual(['fake-group']);
  });

  test('starts a group: the account owns it and finds it in the list', async () => {
    const client = createFakeAccountClient(NOW);
    const sent = await requestEmailCode(client, 'tester@example.com');
    if (sent.ok)
      await verifyEmailCode(client, sent.value.email, FAKE_EMAIL_CODE, sent.value.sentAt);
    expect(await canCreateGroup(client)).toEqual({ ok: false, code: 'not_active' });
    await submitAgeCheck(client, { year: 1990, month: 4 }, 'unknown');
    await redeemInvite(client, FAKE_INVITE_CODE);
    await acceptRules(client, 1);

    expect(await canCreateGroup(client)).toEqual({ ok: true, value: null });
    expect(
      await createGroup(client, { name: ' ', visibility: 'public', joinPolicy: 'open' }),
    ).toEqual({ ok: false, code: 'invalid' });
    const refused = [
      { name: 'a'.repeat(81) },
      { description: 'a'.repeat(1001) },
      { visibility: 'secret' },
      { join_policy: 'invite' },
    ].map((bad) =>
      client.rpc('create_group', { name: 'Ok', visibility: 'public', join_policy: 'open', ...bad }),
    );
    expect(await Promise.all(refused)).toEqual(Array(4).fill({ ok: false, code: 'invalid' }));
    const blank = await client.rpc('create_group', {
      name: 'Blank Note',
      description: '  ',
      visibility: 'public',
      join_policy: 'open',
    });
    if (!blank.ok) throw new Error(blank.code);
    const blankGroup = await getGroup(client, String(blank.value));
    expect(blankGroup.ok && blankGroup.value.description).toBeNull();
    const made = await createGroup(client, {
      name: 'Device Test Group',
      description: 'Made on the device.',
      visibility: 'private',
      joinPolicy: 'approval',
    });
    if (!made.ok) throw new Error(made.code);
    const group = await getGroup(client, made.value);
    expect(group.ok && [group.value.name, group.value.membership, group.value.memberCount]).toEqual(
      ['Device Test Group', 'owner', 1],
    );
    const found = await searchGroups(client, 'made on');
    expect(found.ok && found.value.items.map((g) => [g.id, g.visibility])).toEqual([
      [made.value, 'private'],
    ]);
  });

  test('keeps the message policy setting for the Settings screen', async () => {
    const client = await activeClient();
    expect(await getMessagePolicy(client)).toEqual({ ok: true, value: 'everyone' });
    expect(await setMessagePolicy(client, 'nobody')).toEqual({ ok: true, value: null });
    expect(await getMessagePolicy(client)).toEqual({ ok: true, value: 'nobody' });
    expect(await client.rpc('set_message_policy', { policy: 'friends' })).toEqual({
      ok: false,
      code: 'invalid',
    });
  });

  test('has a sample conversation with one unread message, opened from the profile', async () => {
    const client = await activeClient();
    const list = await listConversations(client);
    expect(
      list.ok && list.value.items.map((c) => [c.other?.name ?? c.title, c.kind, c.unreadCount]),
    ).toEqual([
      ['Sample Member', 'direct', 1],
      ['Sample group chat', 'group_chat', 0],
    ]);
    const id = list.ok ? list.value.items[0]?.id : undefined;
    expect(await canMessage(client, 'fake-member')).toEqual({ ok: true, value: true });
    expect(await openDirect(client, 'fake-member')).toEqual({ ok: true, value: id });
    expect(await canMessage(client, 'nobody-here')).toEqual({ ok: true, value: false });
    expect(await openDirect(client, 'nobody-here')).toEqual({
      ok: false,
      code: 'not_accepting_messages',
    });
  });

  test('reads, answers and marks read the sample conversation', async () => {
    const client = await activeClient();
    expect(await send(client, 'fake-talk', 'Thanks!')).toMatchObject({ ok: true });
    const page = await listMessages(client, 'fake-talk');
    expect(page.ok && page.value.items.map((m) => [m.text, m.mine])).toEqual([
      ['Thanks!', true],
      ['Welcome! Write back any time.', false],
    ]);
    const newest = page.ok ? (page.value.items[0]?.id ?? '') : '';
    expect(await markRead(client, 'fake-talk', newest)).toEqual({ ok: true, value: null });
    const list = await listConversations(client);
    expect(list.ok && list.value.items[0]?.unreadCount).toBe(0);
    await setMessagePolicy(client, 'nobody');
    expect(await send(client, 'fake-talk', 'Again')).toEqual({ ok: false, code: 'messages_off' });
  });

  test('keeps the notification switches for the Settings screen', async () => {
    const client = await activeClient();
    const before = await getPreferences(client);
    expect(before.ok && before.value.every((p) => p.on)).toBe(true);
    expect(await setPreference(client, 'reply', false)).toEqual({ ok: true, value: null });
    const after = await getPreferences(client);
    expect(after.ok && after.value.find((p) => p.type === 'reply')).toEqual({
      type: 'reply',
      on: false,
    });
    expect(await client.rpc('set_preference', { type: 'likes', on: true })).toEqual({
      ok: false,
      code: 'invalid',
    });
  });

  test('shows sample notifications for the Notifications screen, and marks them seen', async () => {
    const client = await activeClient();
    const first = await listNotifications(client);
    const items = first.ok ? first.value.items : [];
    const unseen = async () => {
      const res = await listNotifications(client);
      return res.ok ? res.value.items.map((n) => n.seenAt === null) : [];
    };
    expect(items.map((n) => [n.type, n.actor?.name])).toEqual([
      ['reply', 'Sample Member'],
      ['new_follower', 'Sample Member'],
      ['join_request', 'Sample Member'],
    ]);
    expect(await unseen()).toEqual([true, true, false]);
    // Only the given one and older ones are marked.
    expect(await markSeen(client, items[1]!.id)).toEqual({ ok: true, value: null });
    expect(await unseen()).toEqual([true, false, false]);
    expect(await markSeen(client, items[0]!.id)).toEqual({ ok: true, value: null });
    expect(await unseen()).toEqual([false, false, false]);
    expect(await markSeen(client, 'nope')).toEqual({ ok: false, code: 'not_found' });
  });

  test('starts and leaves group chats with members the account follows', async () => {
    const client = await activeClient();
    expect(await getGroupChatMax(client)).toEqual({ ok: true, value: 10 });
    const people = await listFollowing(client, 'fake-actor');
    const ids = people.ok ? people.value.items.map((a) => a.id) : [];
    expect(ids).toEqual(['fake-member', 'fake-requester']);
    const made = await createGroupChat(client, ids, 'Supper');
    expect(made.ok).toBe(true);
    const id = made.ok ? made.value : '';
    const listed = await listConversations(client);
    expect(listed.ok && listed.value.items.find((c) => c.id === id)?.last).toBeNull();
    const inChat = await listChatPeople(client, id);
    expect(inChat.ok && inChat.value.filter((p) => p.me)).toHaveLength(1);
    expect(inChat.ok && inChat.value.map((p) => p.id).sort()).toEqual(['fake-actor', ...ids]);
    expect(await listChatPeople(client, 'fake-talk')).toEqual({ ok: false, code: 'invalid' });
    expect(await send(client, id, 'Hello all')).toMatchObject({ ok: true });
    const titles = async () => {
      const list = await listConversations(client);
      return list.ok ? list.value.items.map((c) => c.title ?? c.other?.name) : [];
    };
    expect(await titles()).toEqual(['Supper', 'Sample Member', 'Sample group chat']);
    expect(await leaveConversation(client, id)).toEqual({ ok: true, value: null });
    expect(await leaveConversation(client, 'fake-chat')).toEqual({ ok: true, value: null });
    expect(await titles()).toEqual(['Sample Member']);
    expect(await leaveConversation(client, 'fake-talk')).toEqual({ ok: false, code: 'invalid' });
  });

  test('joins the open sample group and posts there (K101)', async () => {
    const client = await activeClient();
    expect(await join(client, 'fake-open')).toEqual({ ok: true, value: 'joined' });
    const group = await getGroup(client, 'fake-open');
    expect(group.ok && group.value.may.post).toBe(true);
    const made = await createPost(client, {
      actingAs: 'fake-actor',
      text: 'Hello from the group test.',
      groupId: 'fake-open',
      contentLanguage: 'en',
    });
    expect(made.ok).toBe(true);
    const posts = await getTimeline(client, 'group', 'fake-open');
    expect(posts.ok && posts.value.items.map((p) => p.text)).toEqual([
      'Hello from the group test.',
    ]);
  });

  test('a second seeded account messages back and forth with the first (K101)', async () => {
    const client = await activeClient();
    await updateMyProfile(client, null, { ...draftOf(null), displayName: 'Tester' });
    expect(await send(client, 'fake-talk', 'Hello from the first phone.')).toMatchObject({
      ok: true,
    });
    await signOut(client);

    await signIn(client, FAKE_SECOND_EMAIL);
    expect(await getGate(client)).toMatchObject({ ok: true, value: { state: 'active' } });
    expect(await suggestionsDue(client)).toEqual({ ok: true, value: false });
    const mine = await listMyActors(client);
    expect(mine.ok && mine.value.map((a) => [a.id, a.name])).toEqual([
      ['fake-member', 'Sample Member'],
    ]);
    const list = await listConversations(client);
    expect(
      list.ok && list.value.items.map((c) => [c.id, c.other?.name ?? null, c.unreadCount]),
    ).toEqual([
      ['fake-talk', 'Tester', 1],
      ['fake-chat', null, 1],
    ]);
    const page = await listMessages(client, 'fake-talk');
    expect(page.ok && page.value.items.map((m) => [m.text, m.mine])).toEqual([
      ['Hello from the first phone.', false],
      ['Welcome! Write back any time.', true],
    ]);
    expect(await send(client, 'fake-talk', 'Hello back from the second phone.')).toMatchObject({
      ok: true,
    });
    await signOut(client);

    await signIn(client, 'tester@example.com');
    const back = await listMessages(client, 'fake-talk');
    expect(back.ok && back.value.items.map((m) => [m.text, m.mine])).toEqual([
      ['Hello back from the second phone.', false],
      ['Hello from the first phone.', true],
      ['Welcome! Write back any time.', false],
    ]);
    const tester = await getMyProfile(client);
    expect(tester.ok && tester.value.displayName).toBe('Tester');
  });

  test('reports and blocks Sample Member, who then shows on the blocked list (K101)', async () => {
    const client = await activeClient();
    expect(await getRelationship(client, 'fake-member')).toEqual({
      ok: true,
      value: { following: false, followedBy: false, blocking: false, muting: false, canMute: true },
    });
    expect((await getFollowCounts(client, 'fake-member')).ok).toBe(true);
    expect(await report(client, 'profile', 'fake-member', 'spam')).toEqual({
      ok: true,
      value: null,
    });
    expect(await report(client, 'profile', 'fake-member', 'nonsense' as 'spam')).toEqual({
      ok: false,
      code: 'invalid',
    });
    expect(await mute(client, 'fake-member')).toEqual({ ok: true, value: null });
    expect(await block(client, 'fake-member')).toEqual({ ok: true, value: null });
    expect(await getRelationship(client, 'fake-member')).toMatchObject({
      ok: true,
      value: { blocking: true },
    });
    const blocked = await listBlocked(client);
    expect(blocked.ok && blocked.value.map((a) => [a.id, a.name])).toEqual([
      ['fake-member', 'Sample Member'],
    ]);
    expect(await unblock(client, 'fake-member')).toEqual({ ok: true, value: null });
    expect(await listBlocked(client)).toEqual({ ok: true, value: [] });
  });

  test('lists whom it mutes, and refuses to mute the page News comes from (0097)', async () => {
    const client = await activeClient();
    expect(await listMuted(client)).toEqual({ ok: true, value: { items: [], next: null } });
    expect(await mute(client, 'fake-member')).toEqual({ ok: true, value: null });
    const muted = await listMuted(client);
    expect(muted.ok && muted.value.items.map((a) => [a.id, a.name])).toEqual([
      ['fake-member', 'Sample Member'],
    ]);
    expect(await unmute(client, 'fake-member')).toEqual({ ok: true, value: null });
    expect(await listMuted(client)).toEqual({ ok: true, value: { items: [], next: null } });
    expect(await mute(client, 'fake-page')).toEqual({ ok: false, code: 'invalid' });
    expect(await getRelationship(client, 'fake-page')).toMatchObject({
      ok: true,
      value: { canMute: false },
    });
  });

  test('lists a sample event, opens it from its post and says going (K101)', async () => {
    const client = await activeClient();
    const page = await listEvents(client);
    const event = page.ok ? page.value.items[0] : undefined;
    expect(event).toMatchObject({ title: 'Sample dance for device tests', going: false });
    expect(page.ok && page.value.items).toHaveLength(1);
    expect(event && event.startsAt > NOW().toISOString()).toBe(true);
    const post = await getPost(client, event?.postId ?? '');
    expect(post.ok && post.value.available && post.value.post.subject).toMatchObject({
      type: 'event',
      id: event?.id,
    });
    const before = event?.goingCount ?? 0;
    expect(await setGoing(client, event?.id ?? '', true)).toEqual({ ok: true, value: before + 1 });
    expect(await getEvent(client, event?.id ?? '')).toMatchObject({
      ok: true,
      value: { going: true, goingCount: before + 1 },
    });
    expect(await setGoing(client, 'nope', true)).toEqual({ ok: false, code: 'not_found' });
    expect(await listEvents(client, { mode: 'online' })).toEqual({
      ok: true,
      value: { items: [], nextCursor: null },
    });
  });

  test('asks for deletion, signs in again to the pending deletion and cancels it (K101)', async () => {
    const client = await activeClient();
    const asked = await requestDeletion(client);
    expect(asked.ok && asked.value > NOW().toISOString()).toBe(true);
    await signOut(client, 'global');
    await signIn(client, 'tester@example.com');
    expect(await getGate(client)).toMatchObject({
      ok: true,
      value: { state: 'deletion_pending', purgeAt: asked.ok ? asked.value : '' },
    });
    expect(await getTimeline(client, 'everyone')).toEqual({ ok: false, code: 'not_active' });
    expect(await cancelDeletion(client)).toEqual({ ok: true, value: 'active' });
    expect(await cancelDeletion(client)).toEqual({ ok: false, code: 'invalid_transition' });
    expect(await getGate(client)).toMatchObject({ ok: true, value: { state: 'active' } });
  });

  test('each account keeps its own groups, follows, blocks, mutes, going and policy (K101)', async () => {
    const client = await activeClient();
    await join(client, 'fake-open');
    await follow(client, 'fake-page');
    await mute(client, 'fake-requester');
    await block(client, 'fake-requester');
    await setGoing(client, 'fake-event', true);
    await setMessagePolicy(client, 'following');
    const made = await createPost(client, {
      actingAs: 'fake-actor',
      text: 'Mine.',
      contentLanguage: 'en',
    });
    const postId = made.ok ? made.value.id : '';
    await signOut(client);

    await signIn(client, FAKE_SECOND_EMAIL);
    const open = await getGroup(client, 'fake-open');
    expect(open.ok && open.value.myRole).toBeNull();
    const own = await getGroup(client, 'fake-group');
    expect(own.ok && own.value.myRole).toBe('owner');
    expect(await getRelationship(client, 'fake-page')).toMatchObject({
      ok: true,
      value: { following: false },
    });
    expect(await getRelationship(client, 'fake-requester')).toMatchObject({
      ok: true,
      value: { blocking: false, muting: false },
    });
    expect(await listBlocked(client)).toEqual({ ok: true, value: [] });
    expect(await getEvent(client, 'fake-event')).toMatchObject({
      ok: true,
      value: { going: false },
    });
    expect(await getMessagePolicy(client)).toEqual({ ok: true, value: 'everyone' });
    // The tester's post is there for Sample Member, but not as theirs.
    const post = await getPost(client, postId);
    expect(post.ok && post.value.available && post.value.post.mine).toBe(false);
    await signOut(client);

    await signIn(client, 'tester@example.com');
    const back = await getGroup(client, 'fake-open');
    expect(back.ok && back.value.myRole).toBe('member');
    expect(await getRelationship(client, 'fake-requester')).toMatchObject({
      ok: true,
      value: { blocking: true, muting: true },
    });
    expect(await getEvent(client, 'fake-event')).toMatchObject({
      ok: true,
      value: { going: true },
    });
    expect(await getMessagePolicy(client)).toEqual({ ok: true, value: 'following' });
  });

  test('a block stops messages either way, and Sample Member may block the tester (K101)', async () => {
    const client = await activeClient();
    expect(await canMessage(client, 'fake-member')).toEqual({ ok: true, value: true });
    await block(client, 'fake-member');
    expect(await canMessage(client, 'fake-member')).toEqual({ ok: true, value: false });
    expect(await openDirect(client, 'fake-member')).toEqual({
      ok: false,
      code: 'not_accepting_messages',
    });
    await signOut(client);

    // Blocked by the tester: Sample Member can't write to them either.
    await signIn(client, FAKE_SECOND_EMAIL);
    expect(await canMessage(client, 'fake-actor')).toEqual({ ok: true, value: false });
    expect(await openDirect(client, 'fake-actor')).toEqual({
      ok: false,
      code: 'not_accepting_messages',
    });
    await signOut(client);
    await signIn(client, 'tester@example.com');
    await unblock(client, 'fake-member');
    await signOut(client);

    await signIn(client, FAKE_SECOND_EMAIL);
    expect(await canMessage(client, 'fake-actor')).toEqual({ ok: true, value: true });
    expect(await block(client, 'fake-actor')).toEqual({ ok: true, value: null });
    const blocked = await listBlocked(client);
    expect(blocked.ok && blocked.value.map((a) => a.id)).toEqual(['fake-actor']);
    expect(await canMessage(client, 'fake-actor')).toEqual({ ok: true, value: false });
    expect(await block(client, 'fake-member')).toEqual({ ok: false, code: 'not_found' });
    await signOut(client);
    await signIn(client, 'tester@example.com');
    expect(await canMessage(client, 'fake-member')).toEqual({ ok: true, value: false });
  });

  describe('feedback (FB13)', () => {
    const memberEnv: FeedbackEnv = {
      app: { version: '1.0.0', build: '1', variant: 'dev', platform: 'android', uiLanguage: 'en' },
      device: { model: 'Pixel 8', os: 'Android 15' },
      signedIn: true,
      deviceId: null,
      memberCode: null,
    };
    const visitorEnv: FeedbackEnv = {
      ...memberEnv,
      signedIn: false,
      deviceId: '11111111-2222-4333-8444-555555555555',
    };
    let n = 0;
    const makeId = () => `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`;
    const item = (text: string, more: Partial<WaitingItem> = {}): WaitingItem => ({
      ...newFeedback({ kind: 'problem', text, area: 'settings' }, makeId, NOW()),
      ...more,
    });

    test('the settings are the server defaults, for visitors too', async () => {
      const settings = {
        ok: true,
        value: {
          enabled: true,
          visitorEnabled: true,
          attachMemberCode: true,
          screenshotsEnabled: true,
          maxTextChars: 2000,
          maxScreenshots: 3,
          crashException: true,
        },
      };
      expect(await getFeedbackSettings(createFakeAccountClient(NOW))).toEqual(settings);
      expect(await getFeedbackSettings(await activeClient())).toEqual(settings);
    });

    test("a member reads their own code, the same every time; a visitor can't", async () => {
      const client = await activeClient();
      expect(FAKE_MEMBER_CODE).toMatch(/^M-[23456789ABCDEFGHJKMNPQRSTUVWXYZ]{5}$/);
      expect(await getFeedbackMemberCode(client)).toEqual({ ok: true, value: FAKE_MEMBER_CODE });
      expect(await getFeedbackMemberCode(client)).toEqual({ ok: true, value: FAKE_MEMBER_CODE });
      expect(await getFeedbackMemberCode(createFakeAccountClient(NOW))).toEqual({
        ok: false,
        code: 'unauthenticated',
      });
    });

    test('a member sends: a reference like the real one, the same for the same key', async () => {
      const client = await activeClient();
      const first = item('The feed does not load.');
      const sent = await sendFeedback(client, first, memberEnv);
      expect(sent).toEqual({ state: 'sent', reference: '7KQ-4M2', admitted: true });
      // A retry of the same item (the answer was lost) gets the same reference.
      expect(await sendFeedback(client, first, memberEnv)).toEqual(sent);
      const second = await sendFeedback(client, item('Another one.'), memberEnv);
      expect(second).toEqual({ state: 'sent', reference: '7KQ-4M3', admitted: true });
      const quota = await getFeedbackQuota(client);
      expect(quota.ok && quota.value).toMatchObject({ dailyLimit: 5, used: 2, crashLeft: 2 });
    });

    test('the offline marker answers network once per item; pressed again, it sends', async () => {
      const client = await activeClient();
      const offline = item(`Saved while offline ${FAKE_OFFLINE_MARKER}`);
      expect(await sendFeedback(client, offline, memberEnv)).toEqual({
        state: 'offline',
        admitted: true,
      });
      const quota = await getFeedbackQuota(client);
      expect(quota.ok && quota.value.used).toBe(0);
      expect(await sendFeedback(client, offline, memberEnv)).toEqual({
        state: 'sent',
        reference: '7KQ-4M2',
        admitted: true,
      });
    });

    test('an offline item edited after its first try (a new key) is offline once again', async () => {
      const client = await activeClient();
      const offline = item(`Saved while offline ${FAKE_OFFLINE_MARKER}`);
      const first = await sendFeedback(client, offline, memberEnv);
      expect(first).toEqual({ state: 'offline', admitted: true });
      // The screen keeps admitted once set, so an edit makes a new key.
      const edited = editFeedback(
        { ...offline, admitted: true },
        { text: `Edited while offline ${FAKE_OFFLINE_MARKER}` },
        makeId,
      );
      expect(edited.key).not.toBe(offline.key);
      expect(await sendFeedback(client, edited, memberEnv)).toEqual({
        state: 'offline',
        admitted: true,
      });
      expect(await sendFeedback(client, edited, memberEnv)).toEqual({
        state: 'sent',
        reference: '7KQ-4M2',
        admitted: true,
      });
    });

    test('text is measured as the function measures it: trimmed, in code points', async () => {
      const client = await activeClient();
      const body = feedbackRequest(item('Measured'), memberEnv);
      // 2,000 emoji are 4,000 UTF-16 units but 2,000 characters to the function.
      const send = (text: string) =>
        client.invoke('send-feedback', { ...body, idempotency_key: makeId(), text });
      expect((await send(`  ${'\u{1F600}'.repeat(2000)}  `)).ok).toBe(true);
      expect(await send('\u{1F600}'.repeat(2001))).toEqual({ ok: false, code: 'invalid' });
      expect(await send('   ')).toEqual({ ok: false, code: 'invalid' });
    });

    test('after the daily limit a member is rate limited; a crash item gets two more', async () => {
      const client = await activeClient();
      for (let i = 0; i < 5; i++) {
        expect((await sendFeedback(client, item(`Item ${i}`), memberEnv)).state).toBe('sent');
      }
      expect(await sendFeedback(client, item('Sixth'), memberEnv)).toEqual({
        state: 'limit',
        admitted: true,
      });
      const quota = await getFeedbackQuota(client);
      expect(quota.ok && quota.value).toMatchObject({ used: 5, atLimit: true, crashLeft: 2 });
      const crash = item('It closes', { crash: true });
      expect((await sendFeedback(client, crash, memberEnv)).state).toBe('sent');
    });

    test('a visitor sends without screenshots, two a day per device', async () => {
      const client = createFakeAccountClient(NOW);
      expect(await getFeedbackQuota(client)).toEqual({ ok: false, code: 'unauthenticated' });
      expect((await sendFeedback(client, item('Cannot sign in'), visitorEnv)).state).toBe('sent');
      const second = item('Still cannot');
      const sent = await sendFeedback(client, second, visitorEnv);
      expect(sent).toEqual({ state: 'sent', reference: '7KQ-4M3', admitted: true });
      expect((await sendFeedback(client, item('Third'), visitorEnv)).state).toBe('limit');
      // At the limit, the same item sent again (its answer was lost) gets its reference.
      expect(await sendFeedback(client, second, visitorEnv)).toEqual(sent);
      // A screenshot or no device id is refused, as the function refuses it.
      const body = feedbackRequest(item('Refused'), visitorEnv);
      expect(await client.invoke('send-feedback', { ...body, device_id: null })).toEqual({
        ok: false,
        code: 'invalid',
      });
      expect(
        await client.invoke('send-feedback', {
          ...body,
          device_id: visitorEnv.deviceId,
          screenshots: [makeId()],
        }),
      ).toEqual({ ok: false, code: 'invalid' });
    });

    test('a send that says it is signed in, with no session, is unauthenticated', async () => {
      const client = createFakeAccountClient(NOW);
      expect(await sendFeedback(client, item('Lost session'), memberEnv)).toEqual({
        state: 'signedOut',
        admitted: true,
      });
    });

    test('a key sent by another account is forbidden; other functions answer as before', async () => {
      const client = await activeClient();
      const mine = item('Mine');
      await sendFeedback(client, mine, memberEnv);
      await signOut(client);
      await signIn(client, FAKE_SECOND_EMAIL);
      expect(await sendFeedback(client, mine, memberEnv)).toEqual({
        state: 'invalid',
        admitted: true,
      });
      expect(await client.invoke('unfurl', { url: 'https://example.com' })).toEqual({
        ok: false,
        code: 'unreachable',
      });
    });
  });

  test('every call the fake answers is a database function with those argument names', () => {
    // Read both files' syntax trees: the fake's handlers and the args each
    // reads, and the generated Functions with their Args.
    const tree = (file: string) =>
      ts.createSourceFile(file, fs.readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true);
    const walk = (node: ts.Node, visit: (n: ts.Node) => void) => {
      visit(node);
      node.forEachChild((child) => walk(child, visit));
    };
    const fake = new Map<string, Set<string>>([['list_sign_in_methods', new Set()]]);
    walk(tree(path.join(__dirname, '..', 'src', 'fakeAccount.ts')), (n) => {
      if (!ts.isVariableDeclaration(n) || n.name.getText() !== 'signedIn') return;
      const handlers = n.initializer as ts.ObjectLiteralExpression;
      for (const prop of handlers.properties) {
        const used = new Set<string>();
        walk(prop, (m) => {
          if (ts.isPropertyAccessExpression(m) && m.expression.getText() === 'args')
            used.add(m.name.text);
        });
        fake.set(prop.name?.getText() ?? '', used);
      }
    });
    expect(fake.size).toBeGreaterThan(60);

    const db = new Map<string, Set<string>>();
    const types = path.join(
      __dirname,
      '..',
      '..',
      '..',
      'packages',
      'kernel',
      'src',
      'database.types.ts',
    );
    walk(tree(types), (n) => {
      if (!ts.isPropertySignature(n) || n.name.getText() !== 'Functions') return;
      for (const fn of (n.type as ts.TypeLiteralNode).members) {
        const names = new Set<string>();
        walk(fn, (m) => {
          if (
            ts.isPropertySignature(m) &&
            m.name.getText() === 'Args' &&
            m.type &&
            ts.isTypeLiteralNode(m.type)
          )
            for (const arg of m.type.members) names.add((arg.name as ts.StringLiteral).text);
        });
        db.set((fn.name as ts.StringLiteral).text, names);
      }
    });
    expect(db.size).toBeGreaterThan(60);

    const wrong = [...fake].flatMap(([name, args]) =>
      !db.has(name)
        ? [`${name}: no such function`]
        : [...args].filter((a) => !db.get(name)?.has(a)).map((a) => `${name}: no argument ${a}`),
    );
    expect(wrong).toEqual([]);
  });

  test('the feedback reads return the columns database.types.ts names (FB13)', async () => {
    // The screens read these rows by column; a renamed column in a migration
    // would leave the device flow reading undefined.
    const file = path.join(__dirname, '..', '..', '..', 'packages', 'kernel', 'src');
    const source = ts.createSourceFile(
      'database.types.ts',
      fs.readFileSync(path.join(file, 'database.types.ts'), 'utf8'),
      ts.ScriptTarget.Latest,
      true,
    );
    const columns = new Map<string, string[]>();
    const walk = (node: ts.Node) => {
      if (
        ts.isPropertySignature(node) &&
        ts.isStringLiteral(node.name) &&
        node.type &&
        ts.isTypeLiteralNode(node.type)
      ) {
        const returns = node.type.members.find(
          (m): m is ts.PropertySignature =>
            ts.isPropertySignature(m) && m.name.getText() === 'Returns',
        );
        const row =
          returns?.type && ts.isArrayTypeNode(returns.type) ? returns.type.elementType : null;
        if (row && ts.isTypeLiteralNode(row))
          columns.set(
            node.name.text,
            row.members.map((m) => (m.name as ts.StringLiteral).text).sort(),
          );
      }
      node.forEachChild(walk);
    };
    walk(source);
    const client = await activeClient();
    for (const name of ['feedback_settings', 'feedback_quota'] as const) {
      const rows = await client.rpc(name, {});
      expect(rows.ok).toBe(true);
      const [row] = rows.ok ? (rows.value as Record<string, unknown>[]) : [];
      expect({ name, keys: Object.keys(row ?? {}).sort() }).toEqual({
        name,
        keys: columns.get(name),
      });
    }
  });

  test('refuses account calls before sign-in', async () => {
    const client = createFakeAccountClient(NOW);
    expect(await client.rpc('get_gate', {})).toEqual({ ok: false, code: 'unauthenticated' });
  });

  test('only a build with the flag uses it', () => {
    jest.isolateModules(() => {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const { getClient } = require('@/session') as typeof import('@/session');
      expect(getClient()).toBeNull();
    });
    process.env.EXPO_PUBLIC_FAKE_ACCOUNT = '1';
    jest.isolateModules(() => {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const { getClient } = require('@/session') as typeof import('@/session');
      expect(getClient()).toHaveProperty(FAKE_ACCOUNT_CLIENT_MARKER, true);
    });
  });
});
