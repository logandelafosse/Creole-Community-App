// A stand-in backend for device tests (K33). It signs in with an email code
// and walks one account through the gate in memory, so the Maestro flow runs
// without Supabase, Google or Apple. Only a build made with
// EXPO_PUBLIC_FAKE_ACCOUNT=1 includes it; the export scan fails on its marker.
import { SEND_FUNCTION } from '@kv/feedback';
import { err, ok, type Client, type Result } from '@kv/kernel';

/** Kept in the client object so the export scan can find this file in a bundle. */
export const FAKE_ACCOUNT_CLIENT_MARKER = '__kv_fake_account_client__';
/** The only email code the fake accepts. */
export const FAKE_EMAIL_CODE = '000000';
/** The only invite code the fake accepts. */
export const FAKE_INVITE_CODE = 'TEST-INVITE';
/**
 * The second seeded account (K101): signing in with this email is Sample
 * Member, already through the gate, so the message flow can answer itself.
 */
export const FAKE_SECOND_EMAIL = 'member@example.com';
/**
 * Feedback whose text holds this marker (FB13) gets the answer `network` the
 * first time its item is sent, as with no connection, and is admitted on any
 * later press of the same item (same idempotency key). The device flow uses it
 * to save an item as waiting and send it from Your feedback. An edit after
 * that first try makes a new key (editFeedback), which is offline once again.
 */
export const FAKE_OFFLINE_MARKER = '[offline once]';
const RULES_VERSION = 1;

/** A UUID for a fake row: posts are UUIDs, so their share links can be built. */
const fakeUuid = (series: number, n: number) =>
  `00000000-0000-4000-8${series}00-${String(n).padStart(12, '0')}`;
/**
 * The sample posts' ids: the first has sample comments; the fourth is the
 * group's; the fifth announces the sample event.
 */
export const FAKE_POST_IDS = [1, 2, 3, 4, 5].map((n) => fakeUuid(0, n)) as [
  string,
  string,
  string,
  string,
  string,
];

/**
 * Sample stories: one printed in Kouri-Vini and English, one in English alone,
 * one in Kouri-Vini alone. All of their text is English that says which it is.
 * Their address is a real page, which .maestro/article.yaml waits for.
 */
function sampleArticles(now: Date) {
  const story = (n: number, title: string, first: string, ...more: string[]) => {
    const published_at = new Date(now.getTime() - n * 86_400_000).toISOString();
    const versions = Object.fromEntries(
      [first, ...more].map((lang) => {
        const version = `${lang === 'lou' ? 'Kouri-Vini' : 'English'} version`;
        const headline = `${title}, ${version}`;
        const teaser = `Placeholder teaser for device tests, ${version}.`;
        const url = `https://example.com/?story=${n}&language=${lang}`;
        return [lang, { headline, teaser, url, image_url: null, published_at, section_name: null }];
      }),
    );
    const article_id = n === 1 ? 'fake-article' : `fake-article-${n}`;
    const ids = { article_id, post_id: FAKE_POST_IDS[1], source_key: 'fake' };
    const rest = { author: null, section_code: 'news', next_cursor: null, versions };
    return { ...ids, ...versions[first]!, ...rest };
  };
  return [
    story(1, 'Sample article for device tests', 'lou', 'en'),
    story(2, 'Second placeholder headline', 'lou', 'en'),
    story(3, 'Third placeholder headline', 'en'),
    story(4, 'Fourth placeholder headline', 'lou'),
  ];
}

const SAMPLE_SECTIONS = [
  {
    section_code: 'news',
    name: 'Sample news (Kouri-Vini)',
    names: { lou: 'Sample news (Kouri-Vini)', en: 'Sample news (English)' },
    position: 1,
  },
];

/** A few English sample posts for the Home tab on device tests (K52). */
function samplePosts(now: Date) {
  const ago = (minutes: number) => new Date(now.getTime() - minutes * 60_000).toISOString();
  const post = (id: string, minutes: number, more: Record<string, unknown>) => ({
    post_id: id,
    author_actor_id: 'fake-member',
    author_kind: 'member',
    author_name: 'Sample Member',
    author_avatar_media_id: null,
    text: null,
    photo_media_ids: [],
    link_url: null,
    group_id: null,
    content_language: 'en',
    state: 'published',
    subject_type: null,
    subject_id: null,
    subject_preview: null,
    created_at: ago(minutes),
    edited_at: null,
    mine: false,
    comment_count: 0,
    reaction_counts: {},
    my_reaction: null,
    next_cursor: null,
    ...more,
  });
  return [
    post(FAKE_POST_IDS[0], 5, {
      text: 'Sample post for device tests: the dance at the hall starts at seven.',
      comment_count: 2,
      reaction_counts: { like: 4 },
    }),
    post(FAKE_POST_IDS[1], 90, {
      author_actor_id: 'fake-page',
      author_kind: 'page',
      author_name: 'Sample Page',
      subject_type: 'article',
      subject_id: 'fake-article',
      subject_preview: sampleArticles(now)[0],
      content_language: 'lou',
    }),
    post(FAKE_POST_IDS[2], 60 * 30, {
      text: 'Another sample post, with a link.',
      link_url: 'https://example.com/sample',
      edited_at: ago(60 * 20),
    }),
  ];
}

/** The people and pages the sample posts and comments come from, as actor_view rows. */
const SAMPLE_ACTORS = [
  { actor_id: 'fake-member', kind: 'member', name: 'Sample Member' },
  { actor_id: 'fake-page', kind: 'page', name: 'Sample Page' },
].map((a) => ({
  ...a,
  avatar_media_id: null,
  bio: null,
  place: a.kind === 'member' ? 'St. Landry' : null,
  languages: a.kind === 'member' ? ['lou', 'en'] : null,
  kv_level: a.kind === 'member' ? 'fluent' : null,
  professions: a.kind === 'member' ? ['plumber', 'musician'] : [],
  description: null,
  organization_type: null,
  contact: null,
  links: null,
  claimed: false,
}));

/** Two English sample comments on the first sample post (K54). */
function sampleComments(now: Date) {
  const ago = (minutes: number) => new Date(now.getTime() - minutes * 60_000).toISOString();
  const comment = (id: string, minutes: number, text: string) => ({
    comment_id: id,
    author_actor_id: 'fake-member',
    author_kind: 'member',
    author_name: 'Sample Member',
    author_avatar_media_id: null,
    text,
    state: 'published',
    created_at: ago(minutes),
    mine: false,
    reaction_counts: {},
    my_reaction: null,
  });
  return [
    comment('fake-comment-1', 4, 'Sample comment for device tests.'),
    comment('fake-comment-2', 2, 'Another sample comment.'),
  ];
}

/** English sample library resources, in title order; examples of each type and language. */
const SAMPLES: {
  type_code: string;
  title: string;
  languages: string[];
  url?: string;
  image_url?: string;
}[] = [
  { type_code: 'book', title: 'Sample Anthology', languages: ['kouri_vini', 'louisiana_french'] },
  { type_code: 'learning', title: 'Sample Dictionary', languages: ['louisiana_french'] },
  { type_code: 'learning', title: 'Sample Glossary', languages: ['louisiana_spanish'] },
  { type_code: 'learning', title: 'Sample Lessons', languages: ['kouri_vini'] },
  { type_code: 'music', title: 'Sample Playlist', languages: ['kouri_vini'] },
  {
    type_code: 'video',
    title: 'Sample Story Hour',
    languages: [],
    // The video that YouTube's own guide to its player uses as its example.
    url: 'https://www.youtube.com/watch?v=M7lc1UVf-VE',
    image_url: 'https://i.ytimg.com/vi/M7lc1UVf-VE/hqdefault.jpg',
  },
  {
    type_code: 'learning',
    title: 'Sample Talk Show',
    languages: ['kouri_vini'],
    url: 'https://open.spotify.com/show/7AE8J1XDKV7k1Gq8uXV3Sn',
  },
];
const SAMPLE_RESOURCES = SAMPLES.map((r, i) => ({
  resource_id: `fake-resource-${i + 1}`,
  description: 'A sample resource for device tests.',
  url: 'https://example.com/sample',
  image_url: null,
  post_id: null,
  next_cursor: null,
  ...r,
}));

/** The sample resources of a type and a language, or of all; the fake ignores the search. */
const resourcesOf = (type: unknown, language: unknown) =>
  SAMPLE_RESOURCES.filter(
    (r) => (!type || r.type_code === type) && (!language || r.languages.includes(String(language))),
  );

type GroupRow = {
  group_id: string;
  name: string;
  description: string | null;
  visibility: string;
  join_policy: string;
  photo_media_id: string | null;
};

/**
 * English sample groups: a public one the account is in and a private one
 * (K55), and a private one the account owns, with a member and a request to
 * manage (K58), and a public one anyone can join (K101).
 */
const SAMPLE_GROUPS: GroupRow[] = [
  {
    group_id: 'fake-group',
    name: 'Sample Group',
    description: 'A sample group for device tests.',
    visibility: 'public',
    join_policy: 'open',
  },
  {
    group_id: 'fake-private',
    name: 'Sample Private Group',
    description: 'A private sample group for device tests.',
    visibility: 'private',
    join_policy: 'approval',
  },
  {
    group_id: 'fake-club',
    name: 'Sample Club',
    description: 'A sample group the account owns, for device tests.',
    visibility: 'private',
    join_policy: 'approval',
  },
  {
    group_id: 'fake-open',
    name: 'Sample Open Group',
    description: 'A public sample group anyone can join, for device tests.',
    visibility: 'public',
    join_policy: 'open',
  },
].map((g) => ({ ...g, photo_media_id: null }));

/** The sample group's one post. */
function groupPosts(now: Date) {
  const [first] = samplePosts(now);
  return [
    {
      ...first,
      post_id: FAKE_POST_IDS[3],
      group_id: 'fake-group',
      text: 'Sample group post for device tests.',
      comment_count: 0,
      reaction_counts: {},
    },
  ];
}

/** The sample event (K101), soon, in person, organized by Sample Member. */
function sampleEvent(now: Date, going: boolean) {
  const at = (days: number, hours = 0) =>
    new Date(now.getTime() + (days * 24 + hours) * 3_600_000).toISOString();
  return {
    event_id: 'fake-event',
    post_id: FAKE_POST_IDS[4],
    organizer_actor_id: 'fake-member',
    organizer_kind: 'member',
    organizer_name: 'Sample Member',
    organizer_avatar_media_id: null,
    organizer_hidden: false,
    title: 'Sample dance for device tests',
    description: 'A sample event for device tests.',
    starts_at: at(3),
    ends_at: at(3, 3),
    time_zone: 'America/Chicago',
    event_mode: 'in_person',
    place: 'Sample Hall',
    online_url: null,
    group_id: null,
    state: 'scheduled',
    going_count: 12 + (going ? 1 : 0),
    going,
    mine: false,
    next_cursor: null,
  };
}

/** The sample event's announcing post. */
function eventPost(now: Date) {
  const [first] = samplePosts(now);
  return {
    ...first,
    post_id: FAKE_POST_IDS[4],
    text: 'A sample event for device tests.',
    subject_type: 'event',
    subject_id: 'fake-event',
    subject_preview: { title: 'Sample dance for device tests' },
    comment_count: 0,
    reaction_counts: {},
  };
}

const REPORT_SUBJECTS = ['profile', 'post', 'comment', 'message'];
const REPORT_REASONS = [
  'spam',
  'harassment',
  'hate',
  'sexual',
  'violence',
  'false_information',
  'impersonation',
  'other',
];

// Feedback (FB13): the server's defaults (0079_feedback.sql) and references in
// its XXX-XXX alphabet, numbered from 7KQ-4M2 so a run always shows the same.
const FEEDBACK_DEFAULTS = {
  enabled: true,
  visitor_enabled: true,
  attach_member_code: false,
  screenshots_enabled: true,
  max_text_chars: 2000,
  max_screenshots: 3,
  crash_exception: true,
};
const FEEDBACK_LIMIT = { member: 5, crashExtra: 2, visitor: 2 };
const REFERENCE_ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';
const REFERENCE_START = [...'7KQ4M2'].reduce(
  (n, c) => n * REFERENCE_ALPHABET.length + REFERENCE_ALPHABET.indexOf(c),
  0,
);
function feedbackReference(index: number): string {
  let n = REFERENCE_START + index;
  let code = '';
  for (let i = 0; i < 6; i++) {
    code = (REFERENCE_ALPHABET[n % REFERENCE_ALPHABET.length] ?? '2') + code;
    n = Math.floor(n / REFERENCE_ALPHABET.length);
  }
  return `${code.slice(0, 3)}-${code.slice(3)}`;
}
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** The local day, the fake's stand-in for identity.day_time_zone. */
const dayOf = (d: Date) => `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;

/** The send-feedback body in the shape its parse() takes, or null (invalid). */
function feedbackBody(body: Args) {
  const { idempotency_key: key, signed_in: signedIn, kind, text, crash, app } = body;
  const shots = body.screenshots ?? [];
  const detail = body.detail ?? null;
  const deviceId = body.device_id ?? null;
  const shaped =
    typeof key === 'string' &&
    UUID.test(key) &&
    typeof signedIn === 'boolean' &&
    (kind === 'problem' || kind === 'idea') &&
    typeof text === 'string' &&
    text.trim().length > 0 &&
    // Counted as the function counts it: trimmed, in code points.
    [...text.trim()].length <= FEEDBACK_DEFAULTS.max_text_chars &&
    typeof crash === 'boolean' &&
    !(crash && kind === 'idea') &&
    typeof app === 'object' &&
    app !== null &&
    Array.isArray(shots) &&
    shots.every((s) => typeof s === 'string' && UUID.test(s)) &&
    (deviceId === null || (typeof deviceId === 'string' && UUID.test(deviceId)));
  return shaped ? { key, signedIn, text, detail, crash, shots, deviceId } : null;
}

type Session = { user: { id: string; email: string } };
type Listener = (event: string, session: Session | null) => void;
type Args = Record<string, unknown>;

/** Born in that month and year, is the person 18 this month? The birthday month counts. */
function isAdult(year: number, month: number, now: Date): boolean {
  return year * 12 + month <= (now.getFullYear() - 18) * 12 + now.getMonth() + 1;
}

export function createFakeAccountClient(now: () => Date = () => new Date()): Client {
  let session: Session | null = null;
  let state = 'pending_age';
  let uiLanguage: string | null = null;
  let profile: Record<string, unknown> = { display_name: null, setup_done: false };
  // A pending deletion (K96): the state it came from and when the purge comes.
  type Deletion = { before: string; purgeAt: string };
  let deletion: Deletion | null = null;
  let suggestionsDone = false;
  // Who is signed in: the tester (fake-actor) or the second seeded account,
  // Sample Member (K101), who owns Sample Group. Everything below that is one
  // account's own (gate, profile, groups, follows, blocks, mutes, going, who
  // may message it) is swapped on sign-in; the other's waits in `away`.
  let me = 'fake-actor';
  let away = {
    state: 'active',
    uiLanguage: null as string | null,
    profile: { display_name: 'Sample Member', setup_done: true } as Record<string, unknown>,
    deletion: null as Deletion | null,
    suggestionsDone: true,
    roles: new Map([['fake-group', 'owner']]),
    requested: new Set<string>(),
    following: new Set<string>(),
    blocked: new Map<string, string>(),
    muted: new Map<string, string>(),
    going: false,
    messagePolicy: 'everyone',
  };
  const switchTo = (actor: string) => {
    if (actor === me) return;
    const here = { state, uiLanguage, profile, deletion, suggestionsDone, roles, requested };
    const more = { following, blocked, muted, going, messagePolicy };
    ({ state, uiLanguage, profile, deletion, suggestionsDone, roles, requested } = away);
    ({ following, blocked, muted, going, messagePolicy } = away);
    away = { ...here, ...more };
    me = actor;
  };
  const otherAccount = () => (me === 'fake-actor' ? 'fake-member' : 'fake-actor');
  // Feedback (FB13): what send-feedback admitted, by idempotency key, and the
  // keys that already had their one offline answer.
  type Admitted = { owner: string; reference: string; day: string };
  const admittedFeedback = new Map<string, Admitted>();
  const offlineOnce = new Set<string>();
  const sentToday = (owner: string) =>
    [...admittedFeedback.values()].filter((f) => f.owner === owner && f.day === dayOf(now()))
      .length;
  /** send-feedback (supabase/functions/send-feedback/handler.ts), in its order of answers. */
  const sendFeedbackHere = (body: Args): Result<{ reference: string }> => {
    if (body.public_ok !== true) return err('feedback_off');
    const input = feedbackBody(body);
    if (!input) return err('invalid');
    if (input.signedIn && !session) return err('unauthenticated');
    const visitor = !session;
    if (visitor && (input.shots.length > 0 || input.deviceId === null)) return err('invalid');
    if (input.text.includes(FAKE_OFFLINE_MARKER) && !offlineOnce.has(input.key)) {
      offlineOnce.add(input.key);
      return err('network');
    }
    // The function looks for much more (send-feedback/identity.ts).
    if (/\S@\S+\.\S/.test(`${input.text} ${String(input.detail ?? '')}`)) {
      return err('personal_details');
    }
    const owner = session ? session.user.id : `device:${String(input.deviceId)}`;
    const existing = admittedFeedback.get(input.key);
    if (existing) {
      return existing.owner === owner ? ok({ reference: existing.reference }) : err('forbidden');
    }
    if (input.shots.length > FEEDBACK_DEFAULTS.max_screenshots) return err('invalid');
    const limit = visitor
      ? FEEDBACK_LIMIT.visitor
      : FEEDBACK_LIMIT.member + (input.crash ? FEEDBACK_LIMIT.crashExtra : 0);
    if (sentToday(owner) >= limit) return err('rate_limited');
    const reference = feedbackReference(admittedFeedback.size);
    admittedFeedback.set(input.key, { owner, reference, day: dayOf(now()) });
    return ok({ reference });
  };
  // Posts written on the device (K53), newest first, shown on Everyone.
  const mine: Record<string, unknown>[] = [];
  const listeners = new Set<Listener>();
  // Comments by post, made on first use; the account's own are added here.
  const comments = new Map<string, Record<string, unknown>[]>();
  const commentsOn = (post: string) => {
    if (!comments.has(post))
      comments.set(post, post === FAKE_POST_IDS[0] ? sampleComments(now()) : []);
    return comments.get(post) ?? [];
  };
  let made = 0;
  // My role by group (the sample member owns Sample Group), and my requests.
  let roles = new Map<string, string>([
    ['fake-group', 'member'],
    ['fake-club', 'owner'],
  ]);
  let requested = new Set<string>();
  // The suggestions step (K59): a sample page to follow and a group to ask to join.
  let following = new Set<string>();
  // Blocks and mutes (K101), by actor, with when each was made.
  let blocked = new Map<string, string>();
  let muted = new Map<string, string>();
  let going = false;
  // Who may message the account (K64), and its conversations (K67) by id,
  // each with its members (two for a direct one; a group chat has a title,
  // K68), its messages oldest first and how many each member has read.
  let messagePolicy = 'everyone';
  type Talk = {
    direct: boolean;
    members: string[];
    title?: string;
    messages: Record<string, unknown>[];
    read: Record<string, number>;
    /** When a chat with no message yet was made. */
    since?: string;
  };
  const welcome = {
    message_id: 'fake-message-1',
    sender_actor_id: 'fake-member',
    text: 'Welcome! Write back any time.',
    state: 'sent',
    created_at: new Date(now().getTime() - 30 * 60_000).toISOString(),
  };
  const said = (id: string, sender: string, minutes: number, text: string) => ({
    ...welcome,
    message_id: id,
    sender_actor_id: sender,
    text,
    created_at: new Date(now().getTime() - minutes * 60_000).toISOString(),
  });
  const chat = [
    said('fake-chat-1', 'fake-member', 50, 'Sample group message for device tests.'),
    said('fake-chat-2', 'fake-member', 48, 'A second sample message.'),
    said('fake-chat-3', 'fake-requester', 45, 'Another sample group message.'),
  ];
  const pair = ['fake-actor', 'fake-member'];
  const talks = new Map<string, Talk>([
    ['fake-talk', { direct: true, members: pair, messages: [welcome], read: { 'fake-member': 1 } }],
    [
      'fake-chat',
      {
        direct: false,
        members: [...pair, 'fake-requester'],
        title: 'Sample group chat',
        messages: chat,
        read: { 'fake-actor': 3 },
      },
    ],
  ]);
  const myTalk = (id: unknown) => {
    const talk = talks.get(String(id));
    return talk?.members.includes(me) ? talk : undefined;
  };
  const otherIn = (talk: Talk) =>
    talk.direct ? (talk.members.find((m) => m !== me) ?? null) : null;
  // Sample notifications (K72), newest first: two unseen and one seen.
  const ago = (min: number) => new Date(now().getTime() - min * 60_000).toISOString();
  const inbox = [
    ['fake-note-1', 'reply', { post_id: FAKE_POST_IDS[0], comment_id: 'fake-comment-1' }, 4],
    ['fake-note-2', 'new_follower', {}, 50],
    ['fake-note-3', 'join_request', { group_id: 'fake-club', request_id: 'fake-request' }, 1500],
  ].map(([id, type, params, min]) => ({
    notification_id: id,
    type,
    params,
    actor_id: 'fake-member',
    seen_at: min === 1500 ? ago(1400) : null,
    created_at: ago(min as number),
  }));
  // Notification switches (K72), all on to start.
  const notify = new Map(
    [
      'claim_decided',
      'claim_submitted',
      'join_answer',
      'join_request',
      'new_follower',
      'new_message',
      'reply',
    ].map((t) => [t, true]),
  );
  // Sample Club (K58): its other members' roles, and who is waiting to join.
  const club = new Map<string, string>([['fake-member', 'member']]);
  const clubAsks = new Map([['fake-request', 'fake-requester']]);
  const NAMES: Record<string, string> = {
    'fake-member': 'Sample Member',
    'fake-requester': 'Sample Requester',
  };
  // The two accounts' names come from their profiles; the rest are samples.
  const nameOf = (id: string): string | null => {
    if (id === me) return (profile.display_name as string | null) ?? null;
    if (id === 'fake-actor' || id === 'fake-member')
      return (away.profile.display_name as string | null) ?? null;
    return NAMES[id] ?? null;
  };
  // The sample page is one News is published from, so it can't be muted (0097).
  const isSourcePage = (id: string) => id === 'fake-page';
  // Someone's row on the blocked or muted list.
  const listedAs = (actor_id: string) => ({
    actor_id,
    kind: actor_id === 'fake-page' ? 'page' : 'member',
    name: SAMPLE_ACTORS.find((s) => s.actor_id === actor_id)?.name ?? nameOf(actor_id),
    avatar_media_id: null,
  });
  // No message either way between two actors when one blocks the other.
  const blockedWith = (id: string) =>
    blocked.has(id) || (id === otherAccount() && away.blocked.has(me));
  const canReach = (id: string) =>
    id !== me && (id in NAMES || id === 'fake-actor') && !blockedWith(id);
  // The sample groups, and groups the account started (K56), which only it is in.
  const groups = [...SAMPLE_GROUPS];
  const started = new Set<string>();
  const groupCard = (g: GroupRow) => ({
    ...g,
    member_count: started.has(g.group_id)
      ? 1
      : g.group_id === 'fake-group'
        ? 1 + (roles.has(g.group_id) ? 1 : 0)
        : g.group_id === 'fake-club'
          ? 1 + club.size
          : 3,
    my_role: roles.get(g.group_id) ?? null,
  });
  const findGroup = (id: unknown) => groups.find((g) => g.group_id === id);
  const allPosts = (): Record<string, unknown>[] => [
    ...mine,
    ...samplePosts(now()),
    ...groupPosts(now()),
    eventPost(now()),
  ];
  // A post or comment is mine when whoever is signed in wrote it.
  const seen = (row: Record<string, unknown>) => ({ ...row, mine: row.author_actor_id === me });
  const emit = (event: string) => listeners.forEach((listener) => listener(event, session));

  const signedIn: Record<string, (args: Args) => Result<unknown>> = {
    get_gate: () =>
      ok([
        {
          state,
          rules_version_due: null,
          ui_language: uiLanguage,
          purge_at: deletion?.purgeAt ?? null,
        },
      ]),
    // Deletion (K96): pending at once, cancelled back to the state it came from.
    request_deletion: () => {
      if (deletion) return err('invalid_transition');
      const purgeAt = new Date(now().getTime() + 14 * 24 * 3_600_000).toISOString();
      deletion = { before: state, purgeAt };
      state = 'deletion_pending';
      return ok(purgeAt);
    },
    cancel_deletion: () => {
      if (!deletion) return err('invalid_transition');
      state = deletion.before;
      deletion = null;
      return ok(state);
    },
    save_ui_language: (args) => {
      uiLanguage = String(args.lang);
      return ok(null);
    },
    touch_active_day: () => ok(true),
    update_my_profile: (args) => {
      if (state !== 'active') return err('not_active');
      profile = { ...profile, ...(args.patch as Args), setup_done: true };
      return ok(null);
    },
    // Sample Member, and the tester once they choose a profession.
    list_people: (args) => {
      const mine = { ...SAMPLE_ACTORS[1], professions: [], ...profile, name: profile.display_name };
      const has = (p: Record<string, unknown>, field: string, value: unknown) =>
        !value || ((p[field] as unknown[] | null) ?? []).includes(value);
      return ok(
        [SAMPLE_ACTORS[0] ?? {}, { ...mine, actor_id: me }].filter(
          (p: Record<string, unknown>) =>
            (p.professions as string[]).length > 0 &&
            has(p, 'professions', args.profession) &&
            has(p, 'languages', args.speaks_kv && 'lou') &&
            `${p.name} ${p.place}`.toLowerCase().includes(String(args.search ?? '').toLowerCase()),
        ),
      );
    },
    submit_age_check: (args) => {
      if (state !== 'pending_age') return err('invalid_transition');
      const adult = isAdult(Number(args.birth_year), Number(args.birth_month), now());
      state = adult ? 'pending_invite' : 'age_ineligible';
      return ok(state);
    },
    redeem_invite: (args) => {
      const good =
        state === 'pending_invite' && String(args.code).toUpperCase() === FAKE_INVITE_CODE;
      if (good) state = 'pending_rules';
      return ok([{ state, error: good ? null : 'invite_invalid' }]);
    },
    get_rules: () =>
      ok([
        {
          version: RULES_VERSION,
          body: 'Test rules for device checks. Be kind, and keep to the subject.',
          body_lang: 'en',
          accepted: state === 'active',
        },
      ]),
    get_timeline: (args) => {
      if (state !== 'active') return err('not_active');
      if (args.kind === 'group') {
        if (args.cursor) return ok([]);
        const samples = args.id === 'fake-group' ? groupPosts(now()) : [];
        return ok([...mine.filter((p) => p.group_id === args.id), ...samples].map(seen));
      }
      // Following shows the empty view, which points to people to follow.
      const everyone = args.kind === 'everyone' && !args.cursor;
      return ok(everyone ? [...mine, ...samplePosts(now())].map(seen) : []);
    },
    list_articles: (args) =>
      state === 'active' ? ok(args.cursor ? [] : sampleArticles(now())) : err('not_active'),
    list_article_sections: () => (state === 'active' ? ok(SAMPLE_SECTIONS) : err('not_active')),
    get_subscribe_url: () => ok(null),
    postable_groups: () =>
      state === 'active'
        ? ok(groups.filter((g) => roles.has(g.group_id)).map(groupCard))
        : err('not_active'),
    search_resources: (args) =>
      state === 'active' ? ok(resourcesOf(args.type, args.language)) : err('not_active'),
    list_learning_resources: (args) =>
      state === 'active' ? ok(resourcesOf('learning', args.language)) : err('not_active'),
    get_resource: (args) =>
      state === 'active'
        ? ok(SAMPLE_RESOURCES.filter((r) => r.resource_id === args.resource))
        : err('not_active'),
    search_groups: (args) => {
      if (state !== 'active') return err('not_active');
      const term = String(args.search ?? '').toLowerCase();
      const hits = groups.filter((g) =>
        `${g.name} ${g.description ?? ''}`.toLowerCase().includes(term),
      );
      return ok(args.cursor_id ? [] : hits.map(groupCard));
    },
    group_view: (args) => {
      if (state !== 'active') return err('not_active');
      const g = findGroup(args.group);
      if (!g) return ok([]);
      const role = roles.get(g.group_id) ?? null;
      const asked = requested.has(g.group_id);
      return ok([
        {
          ...groupCard(g),
          requested: asked,
          may_read: g.visibility === 'public' || role !== null,
          may_post: role !== null,
          may_join: role === null && !asked,
          may_leave: role !== null && role !== 'owner',
          may_see_members: role !== null,
        },
      ]);
    },
    group_members: (args) => {
      if (state !== 'active') return err('not_active');
      if (!roles.has(String(args.group))) return err('forbidden');
      const at = now().toISOString();
      const row = (actor_id: string, name: unknown, role: string) => ({
        actor_id,
        kind: 'member',
        name,
        avatar_media_id: null,
        hidden: false,
        role,
        joined_at: at,
      });
      const self = row('fake-actor', profile.display_name ?? null, 'owner');
      if (started.has(String(args.group))) return ok(args.cursor_id ? [] : [self]);
      if (args.group === 'fake-club') {
        const others = [...club].map(([id, role]) => row(id, NAMES[id], role));
        return ok(args.cursor_id ? [] : [self, ...others]);
      }
      return ok(
        args.cursor_id
          ? []
          : [
              row('fake-member', 'Sample Member', 'owner'),
              row(
                'fake-actor',
                profile.display_name ?? null,
                String(roles.get(String(args.group))),
              ),
            ],
      );
    },
    join: (args) => {
      if (state !== 'active') return err('not_active');
      const g = findGroup(args.group);
      if (!g) return err('not_found');
      if (g.join_policy === 'open') roles.set(g.group_id, 'member');
      else if (!roles.has(g.group_id)) requested.add(g.group_id);
      return ok(roles.has(g.group_id) ? 'joined' : 'requested');
    },
    leave: (args) => {
      if (state !== 'active') return err('not_active');
      roles.delete(String(args.group));
      requested.delete(String(args.group));
      return ok(null);
    },
    actor_groups: (args) => {
      if (state !== 'active') return err('not_active');
      // Sample Member is in Sample Group, and in Sample Club while a member there.
      const theirs =
        args.actor === me
          ? [...roles.keys()]
          : args.actor === otherAccount()
            ? [...away.roles.keys()]
            : [];
      if (args.actor === 'fake-member' && club.has('fake-member')) theirs.push('fake-club');
      return ok(
        groups
          .filter(
            (g) =>
              theirs.includes(g.group_id) && (g.visibility === 'public' || roles.has(g.group_id)),
          )
          .map(groupCard),
      );
    },
    // Managing Sample Club (K58): the account owns it, so every step is allowed.
    list_join_requests: (args) => {
      if (state !== 'active') return err('not_active');
      if (args.group !== 'fake-club') return err('forbidden');
      return ok(
        [...clubAsks].map(([id, actor]) => ({
          request_id: id,
          actor_id: actor,
          kind: 'member',
          name: NAMES[actor],
          avatar_media_id: null,
          hidden: false,
          created_at: now().toISOString(),
        })),
      );
    },
    decide_join_request: (args) => {
      if (state !== 'active') return err('not_active');
      const actor = clubAsks.get(String(args.request));
      if (!actor) return err('not_found');
      clubAsks.delete(String(args.request));
      if (args.approve) club.set(actor, 'member');
      return ok(null);
    },
    remove_member: (args) => {
      if (state !== 'active') return err('not_active');
      if (args.group !== 'fake-club') return err('forbidden');
      if (args.actor === 'fake-actor') return err('owner_role_fixed');
      return club.delete(String(args.actor)) ? ok(null) : err('not_found');
    },
    set_organizer: (args) => {
      if (state !== 'active') return err('not_active');
      if (args.group !== 'fake-club') return err('forbidden');
      if (args.actor === 'fake-actor') return err('owner_role_fixed');
      if (!club.has(String(args.actor))) return err('not_found');
      club.set(String(args.actor), args.on ? 'organizer' : 'member');
      return ok(null);
    },
    set_group_photo: (args) => {
      if (state !== 'active') return err('not_active');
      const g = findGroup(args.group);
      const role = roles.get(String(args.group));
      if (!g || (role !== 'owner' && role !== 'organizer')) return err('forbidden');
      const photo = typeof args.photo === 'string' ? args.photo : null;
      groups[groups.indexOf(g)] = { ...g, photo_media_id: photo };
      return ok(null);
    },
    can_create_group: () =>
      state === 'active'
        ? ok([{ allowed: true, reason: null, active_days: 30, required_days: 30 }])
        : err('not_active'),
    // Refuses what the server refuses (0032, 0124). Keeps no photo: the fake has no media.
    create_group: (args) => {
      if (state !== 'active') return err('not_active');
      const name = String(args.name ?? '').trim();
      const description = typeof args.description === 'string' ? args.description.trim() : '';
      const visibility = String(args.visibility ?? 'public');
      const joinPolicy = String(args.join_policy ?? 'open');
      if (
        !name ||
        Array.from(name).length > 80 ||
        Array.from(description).length > 1000 ||
        !['public', 'private'].includes(visibility) ||
        !['open', 'approval'].includes(joinPolicy) ||
        (visibility === 'private' && joinPolicy === 'open')
      ) {
        return err('invalid');
      }
      const id = `fake-started-${started.size + 1}`;
      groups.push({
        group_id: id,
        name,
        description: description || null,
        visibility,
        join_policy: joinPolicy,
        photo_media_id: null,
      });
      started.add(id);
      roles.set(id, 'owner');
      return ok(id);
    },
    register_media: () => (state === 'active' ? ok(null) : err('not_active')),
    create_post: (args) => {
      if (state !== 'active') return err('not_active');
      if (args.acting_as !== me) return err('forbidden');
      const [sample] = samplePosts(now());
      const id = fakeUuid(1, mine.length + 1);
      mine.unshift({
        ...sample,
        post_id: id,
        author_actor_id: me,
        author_name: profile.display_name ?? null,
        text: args.text ?? null,
        photo_media_ids: args.photo_ids ?? [],
        link_url: args.link ?? null,
        group_id: args.group ?? null,
        content_language: args.content_language,
        comment_count: 0,
        reaction_counts: {},
        mine: true,
      });
      return ok([{ post_id: id, state: 'published', reason: null }]);
    },
    edit_post: (args) => {
      if (state !== 'active') return err('not_active');
      const row = mine.find((p) => p.post_id === args.post && p.author_actor_id === me);
      if (!row) return err('not_found');
      row.text = args.text ?? row.text;
      row.content_language = args.content_language ?? row.content_language;
      row.edited_at = now().toISOString();
      return ok([{ post_id: row.post_id, state: 'published', reason: null }]);
    },
    react: () => (state === 'active' ? ok(null) : err('not_active')),
    get_post: (args) => {
      if (state !== 'active') return err('not_active');
      // The sample posts, and the account's own from create_post.
      const row = allPosts().find((p) => p.post_id === args.post);
      if (!row) return ok([]);
      const count = commentsOn(String(row.post_id)).length;
      const group = groups.find((g) => g.group_id === row.group_id);
      const shareable = !row.group_id || group?.visibility === 'public';
      return ok([{ ...seen(row), unavailable: null, comment_count: count, shareable }]);
    },
    list_comments: (args) => {
      if (state !== 'active') return err('not_active');
      if (!allPosts().some((p) => p.post_id === args.post)) return err('not_found');
      return ok(args.cursor_id ? [] : commentsOn(String(args.post)).map(seen));
    },
    add_comment: (args) => {
      if (state !== 'active') return err('not_active');
      if (args.acting_as !== me) return err('forbidden');
      const id = `fake-comment-mine-${++made}`;
      commentsOn(String(args.post)).push({
        comment_id: id,
        author_actor_id: me,
        author_kind: 'member',
        author_name: profile.display_name ?? null,
        author_avatar_media_id: null,
        text: String(args.text),
        state: 'published',
        created_at: now().toISOString(),
        mine: true,
        reaction_counts: {},
        my_reaction: null,
      });
      return ok([{ comment_id: id, state: 'published', reason: null }]);
    },
    delete_comment: (args) => {
      if (state !== 'active') return err('not_active');
      for (const list of comments.values()) {
        const at = list.findIndex((c) => c.comment_id === args.comment && c.author_actor_id === me);
        if (at >= 0) {
          list.splice(at, 1);
          return ok(null);
        }
      }
      return err('not_found');
    },
    suggestions_due: () => (state === 'active' ? ok(!suggestionsDone) : err('not_active')),
    finish_suggestions: () => {
      if (state !== 'active') return err('not_active');
      suggestionsDone = true;
      return ok(null);
    },
    get_suggestions: () => {
      if (state !== 'active') return err('not_active');
      const group = findGroup('fake-private');
      return ok([
        {
          kind: 'actor',
          ref_id: 'fake-page',
          sort: 1,
          name: 'Sample Page',
          description: 'A sample page for device tests.',
          following: following.has('fake-page'),
        },
        ...(group
          ? [
              {
                ...groupCard(group),
                kind: 'group',
                ref_id: group.group_id,
                sort: 2,
                requested: requested.has(group.group_id),
              },
            ]
          : []),
      ]);
    },
    follow: (args) => {
      if (state !== 'active') return err('not_active');
      if (!SAMPLE_ACTORS.some((a) => a.actor_id === args.actor)) return err('not_found');
      following.add(String(args.actor));
      return ok(null);
    },
    get_message_policy: () => (state === 'active' ? ok(messagePolicy) : err('not_active')),
    set_message_policy: (args) => {
      if (state !== 'active') return err('not_active');
      if (!['everyone', 'following', 'nobody'].includes(String(args.policy))) return err('invalid');
      messagePolicy = String(args.policy);
      return ok(null);
    },
    list_conversations: () => {
      if (state !== 'active') return err('not_active');
      const rows = [...talks].flatMap(([id, c]) => {
        const last = c.messages[c.messages.length - 1];
        if ((!last && c.direct) || !c.members.includes(me)) return [];
        const other = otherIn(c);
        const unread = c.messages.slice(c.read[me] ?? 0).filter((m) => m.sender_actor_id !== me);
        return [
          {
            conversation_id: id,
            kind: c.direct ? 'direct' : 'group_chat',
            title: c.title ?? null,
            closed: false,
            other_actor_id: other,
            other_name: other ? nameOf(other) : null,
            other_avatar_media_id: null,
            last_message_id: last?.message_id ?? null,
            last_sender_actor_id: last?.sender_actor_id ?? null,
            last_text: last?.text ?? null,
            last_at: last?.created_at ?? c.since,
            unread_count: unread.length,
          },
        ];
      });
      return ok(rows.sort((a, b) => String(b.last_at).localeCompare(String(a.last_at))));
    },
    can_message: (args) =>
      ok(state === 'active' && messagePolicy !== 'nobody' && canReach(String(args.actor))),
    open_direct: (args) => {
      const actor = String(args.actor);
      if (state !== 'active' || messagePolicy === 'nobody' || !canReach(actor))
        return err('not_accepting_messages');
      const found = [...talks].find(([, c]) => c.direct && otherIn(c) === actor);
      if (found) return ok(found[0]);
      const id = `fake-talk-${actor}`;
      talks.set(id, { direct: true, members: [me, actor], messages: [], read: {} });
      return ok(id);
    },
    // The members the account follows, for the group chat picker (K68).
    following: () =>
      ok(
        Object.entries(NAMES).map(([actor_id, name]) => ({
          actor_id,
          kind: 'member',
          name,
          avatar_media_id: null,
          followed_at: now().toISOString(),
        })),
      ),
    group_chat_max: () => ok(10),
    create_group_chat: (args) => {
      if (state !== 'active') return err('not_active');
      const others = [...new Set(args.actor_ids as string[])];
      if (others.some((a) => !(a in NAMES)) || others.length < 2) return err('invalid');
      const id = `fake-chat-${++made}`;
      const members = [me, ...others];
      const since = now().toISOString();
      const title = String(args.title);
      talks.set(id, { direct: false, members, title, messages: [], read: {}, since });
      return ok(id);
    },
    group_chat_people: (args) => {
      const talk = myTalk(args.conversation);
      if (!talk) return err('not_found');
      if (talk.direct) return err('invalid');
      return ok(
        talk.members
          .filter((a) => !blocked.has(a))
          .map((a) => ({ actor_id: a, name: nameOf(a), avatar_media_id: null, me: a === me }))
          .sort((a, b) => String(a.name).localeCompare(String(b.name))),
      );
    },
    leave_conversation: (args) => {
      const talk = myTalk(args.conversation);
      if (!talk) return err('not_found');
      if (talk.direct) return err('invalid');
      talks.delete(String(args.conversation));
      return ok(null);
    },
    list_messages: (args) => {
      const talk = myTalk(args.conversation);
      if (state !== 'active' || !talk) return err('not_found');
      return ok(
        [...talk.messages].reverse().map((m) => ({ ...m, mine: m.sender_actor_id === me })),
      );
    },
    send: (args) => {
      const talk = myTalk(args.conversation);
      if (state !== 'active' || !talk) return err('not_found');
      if (messagePolicy === 'nobody') return err('messages_off');
      const message_id = `fake-message-mine-${++made}`;
      const text = String(args.text);
      const created_at = now().toISOString();
      talk.messages.push({ message_id, sender_actor_id: me, text, state: 'sent', created_at });
      return ok(message_id);
    },
    mark_read: (args) => {
      const talk = myTalk(args.conversation);
      const at = talk?.messages.findIndex((m) => m.message_id === args.up_to) ?? -1;
      if (!talk || at < 0) return err('not_found');
      talk.read[me] = Math.max(talk.read[me] ?? 0, at + 1);
      return ok(null);
    },
    // Profiles (K101): follows, blocks and mutes, and reports.
    relationship: (args) => {
      if (state !== 'active') return err('not_active');
      const a = String(args.actor);
      return ok([
        {
          following: following.has(a),
          followed_by: false,
          blocking: blocked.has(a),
          muting: muted.has(a),
          can_mute: !isSourcePage(a),
        },
      ]);
    },
    follow_counts: (args) => {
      if (state !== 'active') return err('not_active');
      return blocked.has(String(args.actor)) ? ok([]) : ok([{ followers: 3, following: 2 }]);
    },
    block: (args) => {
      if (state !== 'active') return err('not_active');
      const a = String(args.actor);
      const known = a in NAMES || a === 'fake-actor' || SAMPLE_ACTORS.some((s) => s.actor_id === a);
      if (a === me || !known) return err('not_found');
      blocked.set(a, now().toISOString());
      following.delete(a);
      return ok(null);
    },
    unblock: (args) => (blocked.delete(String(args.actor)), ok(null)),
    mute: (args) => {
      const a = String(args.actor);
      if (isSourcePage(a)) return err('invalid');
      muted.set(a, now().toISOString());
      return ok(null);
    },
    unmute: (args) => (muted.delete(String(args.actor)), ok(null)),
    my_blocked: () => ok([...blocked].map(([id, blocked_at]) => ({ ...listedAs(id), blocked_at }))),
    // Newest first, and never more than a page: the sample has two people.
    my_muted: () =>
      ok([...muted].reverse().map(([id, muted_at]) => ({ ...listedAs(id), muted_at }))),
    report: (args) => {
      if (state !== 'active') return err('not_active');
      const known =
        REPORT_SUBJECTS.includes(String(args.subject_type)) &&
        REPORT_REASONS.includes(String(args.reason));
      return known ? ok(null) : err('invalid');
    },
    // Events (K101): the one sample event, and whether the account is going.
    list_events: (args) => {
      if (state !== 'active') return err('not_active');
      const shown = !args.cursor && !args.group && (!args.mode || args.mode === 'in_person');
      return ok(shown ? [sampleEvent(now(), going)] : []);
    },
    get_event: (args) => {
      if (state !== 'active') return err('not_active');
      return ok(args.event === 'fake-event' ? [sampleEvent(now(), going)] : []);
    },
    set_going: (args) => {
      if (state !== 'active') return err('not_active');
      if (args.event !== 'fake-event') return err('not_found');
      going = args.going === true;
      return ok(sampleEvent(now(), going).going_count);
    },
    list_notifications: () =>
      state === 'active'
        ? ok(inbox.map((n) => ({ ...n, subject_type: null, subject_id: null })))
        : err('not_active'),
    mark_seen: (args) => {
      if (state !== 'active') return err('not_active');
      // Newest first, so up_to and everything after it is at or older.
      const at = inbox.findIndex((n) => n.notification_id === args.up_to);
      if (at < 0) return err('not_found');
      for (const n of inbox.slice(at)) n.seen_at ??= now().toISOString();
      return ok(null);
    },
    get_preferences: () =>
      state === 'active' ? ok([...notify].map(([type, on]) => ({ type, on }))) : err('not_active'),
    set_preference: (args) => {
      if (state !== 'active') return err('not_active');
      if (!notify.has(String(args.type)) || typeof args.on !== 'boolean') return err('invalid');
      notify.set(String(args.type), args.on);
      return ok(null);
    },
    // Feedback (FB13): the switches anyone reads, and the member's day.
    feedback_settings: () => ok([FEEDBACK_DEFAULTS]),
    // The member's own code for the review screen; none while codes are off.
    // Off since feedback is public (0171); the app no longer reads it.
    feedback_member_code: () => ok(null),
    feedback_quota: () => {
      const owner = session?.user.id ?? '';
      const used = sentToday(owner);
      const { member: lim, crashExtra: extra } = FEEDBACK_LIMIT;
      const midnight = new Date(now());
      midnight.setHours(24, 0, 0, 0);
      return ok([
        {
          daily_limit: lim,
          used,
          crash_left: Math.min(extra, Math.max(0, lim + extra - used)),
          resets_at: midnight.toISOString(),
        },
      ]);
    },
    accept_rules: (args) => {
      if (args.version !== RULES_VERSION) return err('rules_outdated');
      state = 'active';
      return ok(state);
    },
  };

  const rpc = async (name: string, args: Args) => {
    if (name === 'list_sign_in_methods') return ok([{ id: 'email' }]);
    // Visitors read the feedback switches too (api.feedback_settings).
    if (name === 'feedback_settings') return signedIn.feedback_settings?.(args) ?? err('not_found');
    if (!session) return err('unauthenticated');
    const handler = signedIn[name];
    return handler ? handler(args) : err('not_found');
  };

  const refused = async () => ({ data: null, error: { message: 'not in the fake client' } });
  const auth = {
    getSession: async () => ({ data: { session }, error: null }),
    onAuthStateChange: (listener: Listener) => {
      listeners.add(listener);
      return { data: { subscription: { unsubscribe: () => listeners.delete(listener) } } };
    },
    signInWithOtp: async () => ({ data: {}, error: null }),
    verifyOtp: async ({ email, token }: { email: string; token: string }) => {
      if (token !== FAKE_EMAIL_CODE)
        return { data: null, error: { code: 'otp_expired', status: 403 } };
      const second = email.trim().toLowerCase() === FAKE_SECOND_EMAIL;
      switchTo(second ? 'fake-member' : 'fake-actor');
      session = { user: { id: second ? 'fake-account-2' : 'fake-account', email } };
      emit('SIGNED_IN');
      return { data: { session }, error: null };
    },
    signOut: async () => {
      session = null;
      emit('SIGNED_OUT');
      return { error: null };
    },
    signInWithIdToken: refused,
    exchangeCodeForSession: refused,
    signInWithOAuth: refused,
  };

  return {
    [FAKE_ACCOUNT_CLIENT_MARKER]: true,
    rpc,
    view: async (name: string, query?: (q: unknown) => unknown) => {
      const active = !!session && state === 'active';
      if (name === 'my_profile' && active) {
        return ok([{ actor_id: me, languages: null, ...profile }]);
      }
      if (name === 'my_actors' && active) {
        const self = { actor_id: me, kind: 'member', name: profile.display_name ?? null };
        return ok([{ ...self, avatar_media_id: null }]);
      }
      if (name === 'actor_view' && active) {
        // Only the eq and in filters matter here; the rest pass the query on.
        let ids: unknown[] | null = null;
        const q: Record<string, (...a: unknown[]) => unknown> = new Proxy(
          {},
          {
            get:
              (_t, key) =>
              (...a: unknown[]) => {
                if (key === 'eq' && a[0] === 'actor_id') ids = [a[1]];
                if (key === 'in' && a[0] === 'actor_id') ids = a[1] as unknown[];
                return q;
              },
          },
        );
        query?.(q);
        return ok(SAMPLE_ACTORS.filter((a) => !ids || ids.includes(a.actor_id)));
      }
      return ok([]);
    },
    // Feedback is answered here (FB13). No link previews on device tests: the
    // post goes without one.
    invoke: async (name: string, body: Args) =>
      name === SEND_FUNCTION ? sendFeedbackHere(body) : err('unreachable'),
    // Photos are taken and dropped; their links lead nowhere.
    storage: {
      upload: async () => (session ? ok(null) : err('unauthenticated')),
      publicUrl: () => '',
      signedUrl: async () => err('not_found'),
      signedUrls: async (_bucket: string, paths: string[]) => ok(paths.map(() => null)),
    },
    // No live channel on device tests: lists load and refresh on their own.
    realtime: { listen: () => () => undefined },
    auth,
  } as unknown as Client;
}
