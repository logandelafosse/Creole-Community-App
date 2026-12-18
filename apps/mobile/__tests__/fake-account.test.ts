import { getActor, listMyActors, updateMyProfile, draftOf } from '@kv/actors';
import {
  addComment,
  createPost,
  deleteComment,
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
import {
  acceptRules,
  getRules,
  redeemInvite,
  requestEmailCode,
  submitAgeCheck,
  verifyEmailCode,
} from '@kv/identity';
import { finishSuggestions, getSuggestions, getTimeline, suggestionsDue } from '@kv/feed';
import { follow, listFollowing } from '@kv/graph';
import {
  canMessage,
  createGroupChat,
  getGroupChatMax,
  getMessagePolicy,
  leaveConversation,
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

import {
  createFakeAccountClient,
  FAKE_ACCOUNT_CLIENT_MARKER,
  FAKE_EMAIL_CODE,
  FAKE_INVITE_CODE,
  FAKE_POST_IDS,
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
const photoOf = () => ({ full: jpeg(), feed: jpeg(), thumb: jpeg() });

/** A fake account signed in and through the gate's server steps. */
async function activeClient() {
  const client = createFakeAccountClient(NOW);
  const sent = await requestEmailCode(client, 'tester@example.com');
  if (sent.ok) await verifyEmailCode(client, sent.value.email, FAKE_EMAIL_CODE, sent.value.sentAt);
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
    // Post ids are UUIDs, so Share builds a link for the sample posts and mine.
    for (const id of ['00000000-0000-4000-8100-000000000001', ...FAKE_POST_IDS]) {
      expect(await shareLink(client, id)).toEqual({
        ok: true,
        value: `https://links.example.com/p/${id}`,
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
