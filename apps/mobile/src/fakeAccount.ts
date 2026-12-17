// A stand-in backend for device tests (K33). It signs in with an email code
// and walks one account through the gate in memory, so the Maestro flow runs
// without Supabase, Google or Apple. Only a build made with
// EXPO_PUBLIC_FAKE_ACCOUNT=1 includes it; the export scan fails on its marker.
import { err, ok, type Client, type Result } from '@kv/kernel';

/** Kept in the client object so the export scan can find this file in a bundle. */
export const FAKE_ACCOUNT_CLIENT_MARKER = '__kv_fake_account_client__';
/** The only email code the fake accepts. */
export const FAKE_EMAIL_CODE = '000000';
/** The only invite code the fake accepts. */
export const FAKE_INVITE_CODE = 'TEST-INVITE';
const RULES_VERSION = 1;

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
    post('fake-post-1', 5, {
      text: 'Sample post for device tests: the dance at the hall starts at seven.',
      comment_count: 2,
      reaction_counts: { like: 4 },
    }),
    post('fake-post-2', 90, {
      author_actor_id: 'fake-page',
      author_kind: 'page',
      author_name: 'Sample Page',
      subject_type: 'article',
      subject_id: 'fake-article',
      subject_preview: { title: 'Sample article for device tests' },
    }),
    post('fake-post-3', 60 * 30, {
      text: 'Another sample post, with a link.',
      link_url: 'https://example.com/sample',
      edited_at: ago(60 * 20),
    }),
  ];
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
  const listeners = new Set<Listener>();
  const emit = (event: string) => listeners.forEach((listener) => listener(event, session));

  const signedIn: Record<string, (args: Args) => Result<unknown>> = {
    get_gate: () => ok([{ state, rules_version_due: null, ui_language: uiLanguage }]),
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
      // Following shows the empty view, which points to people to follow.
      return ok(args.kind === 'everyone' && !args.cursor ? samplePosts(now()) : []);
    },
    react: () => (state === 'active' ? ok(null) : err('not_active')),
    accept_rules: (args) => {
      if (args.version !== RULES_VERSION) return err('rules_outdated');
      state = 'active';
      return ok(state);
    },
  };

  const rpc = async (name: string, args: Args) => {
    if (name === 'list_sign_in_methods') return ok([{ id: 'email' }]);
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
      session = { user: { id: 'fake-account', email } };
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
    view: async (name: string) =>
      name === 'my_profile' && session && state === 'active'
        ? ok([{ actor_id: 'fake-actor', languages: null, ...profile }])
        : ok([]),
    auth,
  } as unknown as Client;
}
