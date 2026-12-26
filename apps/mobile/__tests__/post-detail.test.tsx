import { err, ok, type Client, type Result } from '@kv/kernel';
import { shareUrl } from '@kv/kernel/native';
import { PortalHost } from '@kv/ui/native';
import {
  act,
  configure,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
} from '@testing-library/react-native';

import { smallTouchTargets, unlabeledControls } from '../../../tools/jest/a11y-helpers';

import { clearAvatarCache } from '@/media/avatars';
import { PostDetail } from '@/post/PostDetail';
import { usePostEdits } from '@/post/edited';
import { clearRemovedPosts, useRemovedPosts } from '@/post/removed';

// The post's parts are hidden from screen readers (it speaks as one).
configure({ defaultIncludeHiddenElements: true });

// The switch for Share, which each test may turn on.
let mockShareOn = false;
jest.mock('@kv/kernel', () =>
  Object.defineProperty({ ...jest.requireActual('@kv/kernel') }, 'SHARE_LINKS_ON', {
    get: () => mockShareOn,
  }),
);
jest.mock('@kv/kernel/native', () => ({
  ...jest.requireActual('@kv/kernel/native'),
  shareUrl: jest.fn(),
  openExternal: jest.fn(),
}));
const shareSheet = shareUrl as jest.MockedFunction<typeof shareUrl>;

const postRow = (over: Record<string, unknown> = {}) => ({
  post_id: 'p1',
  author_actor_id: 'a1',
  author_kind: 'member',
  author_name: 'Rosa Fontenot',
  author_avatar_media_id: null,
  text: 'Dance at the hall on Saturday.',
  photo_media_ids: [],
  link_url: null,
  group_id: null,
  content_language: 'en',
  state: 'published',
  subject_type: null,
  subject_id: null,
  subject_preview: null,
  created_at: '2026-12-10T11:00:00Z',
  edited_at: null,
  mine: false,
  comment_count: 2,
  reaction_counts: { like: 3 },
  my_reaction: null,
  unavailable: null,
  shareable: true,
  ...over,
});

const commentRow = (id: string, over: Record<string, unknown> = {}) => ({
  comment_id: id,
  author_actor_id: 'a2',
  author_kind: 'member',
  author_name: 'Jules Guidry',
  author_avatar_media_id: null,
  text: `Comment ${id}`,
  state: 'published',
  created_at: '2026-12-10T11:30:00Z',
  mine: false,
  reaction_counts: { like: 1 },
  my_reaction: null,
  ...over,
});

const actor = (id: string, name: string, kind = 'member', avatar: string | null = null) => ({
  actor_id: id,
  kind,
  name,
  avatar_media_id: avatar,
});

type Answer = Result<unknown> | Promise<Result<unknown>>;
type Handler = (args: Record<string, unknown>) => Answer;

function fakeClient(handlers: Record<string, Handler>, myActors = [actor('me', 'Ada Broussard')]) {
  const base: Record<string, Handler> = {
    get_post: () => ok([postRow()]),
    list_comments: () =>
      ok([
        commentRow('c1'),
        commentRow('c2', {
          author_actor_id: 'hidden',
          author_name: null,
          author_kind: 'member',
          author_hidden: true,
        }),
      ]),
    react: () => ok(null),
    ...handlers,
  };
  const calls: [string, Record<string, unknown>][] = [];
  const rpc = jest.fn(async (name: string, args: Record<string, unknown>) => {
    calls.push([name, args]);
    return base[name]?.(args) ?? err('not_found');
  });
  // Views read: my_actors, and media_view for photo links (the ids asked for).
  const views: [string, unknown[]][] = [];
  const view = jest.fn(async (name: string, build?: (q: unknown) => unknown) => {
    let ids: unknown[] = [];
    const q: Record<string, unknown> = {};
    q.in = (_c: string, v: unknown[]) => ((ids = v), q);
    q.limit = () => q;
    build?.(q);
    views.push([name, ids]);
    if (name === 'my_actors') return ok(myActors);
    return ok([]);
  });
  const storage = { publicUrl: (_b: string, path: string) => `https://cdn/${path}` };
  return { client: { rpc, view, storage } as unknown as Client, calls, views };
}

const nav = () => ({
  onBack: jest.fn(),
  onOpenAuthor: jest.fn(),
  onDeleted: jest.fn(),
  onEditEvent: jest.fn(),
});

async function show(client: Client, n = nav()) {
  const view = await render(
    <>
      <PostDetail client={client} postId="p1" {...n} />
      <PortalHost />
    </>,
  );
  return { n, view };
}

const moreFor = (name: string) => screen.getByRole('button', { name: `More options for ${name}` });

beforeEach(() => {
  clearAvatarCache();
  clearRemovedPosts();
  shareSheet.mockReset();
  mockShareOn = false;
});

describe('post detail', () => {
  test('a long comment scrolls in its box, so Send stays in view', async () => {
    await show(fakeClient({}).client);
    expect((await screen.findByTestId('comment-input')).props.className).toMatch(/\bmax-h-36\b/);
  });

  test('shows the post, its comments with their authors, and a hidden author as Unavailable', async () => {
    const { client, calls, views } = fakeClient({});
    const { n } = await show(client);
    expect(await screen.findByText('Dance at the hall on Saturday.')).toBeTruthy();
    expect(screen.getByText('Rosa Fontenot')).toBeTruthy();
    expect(screen.getByText('Comment c1')).toBeTruthy();
    expect(screen.getByText('Jules Guidry')).toBeTruthy();
    expect(screen.getByText('Unavailable')).toBeTruthy();
    expect(screen.getByRole('header', { name: 'Comments' })).toBeTruthy();
    expect(calls.filter(([name]) => name === 'get_post')).toEqual([['get_post', { post: 'p1' }]]);
    expect(calls).toContainEqual(['list_comments', { post: 'p1', page_size: 30 }]);
    // The authors come with the post and comments: no profile reads.
    expect(views.map(([name]) => name)).not.toContain('actor_view');
    await fireEvent.press(screen.getByRole('button', { name: 'Back' }));
    expect(n.onBack).toHaveBeenCalled();
    await fireEvent.press(screen.getByRole('button', { name: "Open Jules Guidry's profile" }));
    expect(n.onOpenAuthor).toHaveBeenCalledWith('a2');
  });

  test('no comments yet invites the first one', async () => {
    const { client } = fakeClient({ list_comments: () => ok([]) });
    await show(client);
    expect(await screen.findByText('No comments yet. Add the first one.')).toBeTruthy();
  });

  test('my new comment appears at once, as me, and the box clears', async () => {
    const { client, calls } = fakeClient({
      add_comment: () => ok([{ comment_id: 'c9', state: 'published', reason: null }]),
    });
    await show(client);
    await screen.findByText('Comment c1');
    const send = screen.getByTestId('comment-send');
    expect(send.props.accessibilityState).toMatchObject({ disabled: true });
    await fireEvent.changeText(screen.getByTestId('comment-input'), '  See you there  ');
    await fireEvent.press(send);
    expect(calls).toContainEqual([
      'add_comment',
      { post: 'p1', text: 'See you there', acting_as: 'me' },
    ]);
    expect(await screen.findByText('See you there')).toBeTruthy();
    expect(screen.getByText('Ada Broussard')).toBeTruthy();
    expect(screen.getByTestId('comment-input').props.value).toBe('');
    expect(screen.getByTestId('feed-item-comments')).toHaveTextContent('3');
    // Only one list read: the comment came from add_comment's answer.
    expect(calls.filter(([name]) => name === 'list_comments')).toHaveLength(1);
  });

  test('a refresh that started before my comment was added does not drop it', async () => {
    let release: (r: Result<unknown>) => void = () => undefined;
    let hold = false;
    let added = false;
    const rows = () => [
      commentRow('c1'),
      ...(added
        ? [commentRow('c9', { mine: true, author_actor_id: 'me', text: 'See you there' })]
        : []),
    ];
    const { client } = fakeClient({
      get_post: () => ok([postRow({ comment_count: added ? 3 : 2 })]),
      list_comments: () => (hold ? new Promise((r) => (release = r)) : ok(rows())),
      add_comment: () => {
        added = true;
        return ok([{ comment_id: 'c9', state: 'published', reason: null }]);
      },
    });
    await show(client);
    await screen.findByText('Comment c1');
    hold = true;
    const list = screen.getByTestId('post-comments');
    let refreshed: unknown;
    await act(async () => {
      refreshed = list.props.refreshControl.props.onRefresh();
    });
    hold = false;
    await fireEvent.changeText(screen.getByTestId('comment-input'), 'See you there');
    await fireEvent.press(screen.getByTestId('comment-send'));
    expect(await screen.findByText('See you there')).toBeTruthy();
    // The refresh's answer was read before the comment was added: it is dropped.
    await act(async () => {
      release(ok([commentRow('c1')]));
      await refreshed;
    });
    expect(screen.getByText('See you there')).toBeTruthy();
    expect(screen.getAllByTestId('comment-item')).toHaveLength(2);
    expect(screen.getByTestId('feed-item-comments')).toHaveTextContent('3');
  });

  test('a held comment shows the held note; a refused one keeps the draft and says why', async () => {
    let refuse = false;
    const { client } = fakeClient({
      add_comment: () =>
        refuse
          ? err('blocked_term')
          : ok([{ comment_id: 'c9', state: 'held', reason: 'new_account' }]),
    });
    await show(client);
    await screen.findByText('Comment c1');
    await fireEvent.changeText(screen.getByTestId('comment-input'), 'First');
    await fireEvent.press(screen.getByTestId('comment-send'));
    expect(await screen.findByText(/Only you can see this for now/)).toBeTruthy();
    refuse = true;
    await fireEvent.changeText(screen.getByTestId('comment-input'), 'Second');
    await fireEvent.press(screen.getByTestId('comment-send'));
    expect(await screen.findByText(/includes a word the community doesn't allow/)).toBeTruthy();
    expect(screen.getByTestId('comment-input').props.value).toBe('Second');
  });

  test('comment as a page I manage', async () => {
    const { client, calls } = fakeClient(
      { add_comment: () => ok([{ comment_id: 'c9', state: 'published', reason: null }]) },
      [actor('me', 'Ada Broussard'), actor('pg', 'Parish Hall', 'page')],
    );
    await show(client);
    await screen.findByText('Comment c1');
    await fireEvent.press(await screen.findByRole('radio', { name: 'Parish Hall' }));
    await fireEvent.changeText(screen.getByTestId('comment-input'), 'Doors at seven');
    await fireEvent.press(screen.getByTestId('comment-send'));
    expect(calls).toContainEqual([
      'add_comment',
      { post: 'p1', text: 'Doors at seven', acting_as: 'pg' },
    ]);
    // The chip and the new comment's author.
    expect(await screen.findAllByText('Parish Hall')).toHaveLength(2);
  });

  test('likes on the post and a comment change at once and go back when refused', async () => {
    let release: (r: Result<unknown>) => void = () => undefined;
    const { client, calls } = fakeClient({
      react: (args) =>
        args.target_type === 'post' ? new Promise((r) => (release = r)) : err('rate_limited'),
    });
    await show(client);
    await screen.findByText('Comment c1');
    await fireEvent.press(screen.getByTestId('feed-item-like'));
    expect(screen.getByTestId('feed-item-likes')).toHaveTextContent('4');
    expect(calls).toContainEqual(['react', { target_type: 'post', target_id: 'p1', kind: 'like' }]);
    await act(async () => release(err('network')));
    expect(screen.getByTestId('feed-item-likes')).toHaveTextContent('3');
    expect(screen.getByText(/You seem to be offline/)).toBeTruthy();

    const heart = screen.getAllByTestId('comment-item-like')[0]!;
    await fireEvent.press(heart);
    expect(calls).toContainEqual([
      'react',
      { target_type: 'comment', target_id: 'c1', kind: 'like' },
    ]);
    await waitFor(() =>
      expect(screen.getAllByTestId('comment-item-likes')[0]).toHaveTextContent('1'),
    );
    expect(screen.getByText(/too many times/)).toBeTruthy();
  });

  test('a kept like stays, and a second tap clears it', async () => {
    const { client, calls } = fakeClient({});
    await show(client);
    await screen.findByText('Comment c1');
    await fireEvent.press(screen.getByTestId('feed-item-like'));
    await fireEvent.press(screen.getByTestId('feed-item-like'));
    await waitFor(() => expect(screen.getByTestId('feed-item-likes')).toHaveTextContent('3'));
    expect(calls.filter(([n]) => n === 'react').at(-1)).toEqual([
      'react',
      { target_type: 'post', target_id: 'p1' },
    ]);
  });

  test('a second tap on the post waits for the first, so the server ends on the last tap', async () => {
    const pending: ((r: Result<unknown>) => void)[] = [];
    const { client, calls } = fakeClient({ react: () => new Promise((r) => pending.push(r)) });
    await show(client);
    await screen.findByText('Comment c1');
    await fireEvent.press(screen.getByTestId('feed-item-like'));
    await fireEvent.press(screen.getByTestId('feed-item-like'));
    const reacts = () => calls.filter(([name]) => name === 'react');
    expect(reacts()).toHaveLength(1);
    expect(screen.getByTestId('feed-item-likes')).toHaveTextContent('3');
    await act(async () => pending[0]!(ok(null)));
    expect(reacts().map(([, args]) => args.kind ?? null)).toEqual(['like', null]);
    await act(async () => pending[1]!(ok(null)));
    expect(screen.getByTestId('feed-item-likes')).toHaveTextContent('3');
  });

  test('my like on the post stays when I add a comment', async () => {
    const { client } = fakeClient({
      add_comment: () => ok([{ comment_id: 'c9', state: 'published', reason: null }]),
    });
    await show(client);
    await screen.findByText('Comment c1');
    await fireEvent.press(screen.getByTestId('feed-item-like'));
    await fireEvent.changeText(screen.getByTestId('comment-input'), 'Me too');
    await fireEvent.press(screen.getByTestId('comment-send'));
    await screen.findByText('Me too');
    expect(screen.getByTestId('feed-item-likes')).toHaveTextContent('4');
    expect(screen.getByTestId('feed-item-comments')).toHaveTextContent('3');
  });

  test('two quick presses of Send add the comment once, with my picture', async () => {
    let release: (r: Result<unknown>) => void = () => undefined;
    const { client, calls, views } = fakeClient(
      { add_comment: () => new Promise((r) => (release = r)) },
      [actor('me', 'Ada Broussard', 'member', 'ava-me')],
    );
    await show(client);
    await screen.findByText('Comment c1');
    await fireEvent.changeText(screen.getByTestId('comment-input'), 'Once');
    const send = screen.getByTestId('comment-send');
    // Both presses land before the screen draws again (onClick runs onPress).
    await act(async () => {
      send.props.onClick({ nativeEvent: {} });
      send.props.onClick({ nativeEvent: {} });
    });
    await act(async () => release(ok([{ comment_id: 'c9', state: 'published', reason: null }])));
    expect(calls.filter(([name]) => name === 'add_comment')).toHaveLength(1);
    expect(await screen.findAllByText('Once')).toHaveLength(1);
    await waitFor(() =>
      expect(views.some(([name, ids]) => name === 'media_view' && ids.includes('ava-me'))).toBe(
        true,
      ),
    );
  });

  test("someone else's post and comment offer Report, not Edit or Delete", async () => {
    const { client, calls } = fakeClient({ report: () => ok(null) });
    await show(client);
    await screen.findByText('Comment c1');
    await fireEvent.press(moreFor("Rosa Fontenot's post"));
    expect(screen.queryByTestId('post-menu-edit')).toBeNull();
    expect(screen.queryByTestId('post-menu-delete')).toBeNull();
    await fireEvent.press(screen.getByRole('button', { name: 'Report post' }));
    await fireEvent.press(await screen.findByTestId('report-reason-spam'));
    await fireEvent.press(screen.getByTestId('report-send'));
    expect(calls).toContainEqual([
      'report',
      { subject_type: 'post', subject_id: 'p1', reason: 'spam' },
    ]);
    await fireEvent.press(await screen.findByTestId('report-done'));

    await fireEvent.press(moreFor("Jules Guidry's comment"));
    await fireEvent.press(screen.getByRole('button', { name: 'Report comment' }));
    await fireEvent.press(await screen.findByTestId('report-reason-hate'));
    await fireEvent.press(screen.getByTestId('report-send'));
    expect(calls).toContainEqual([
      'report',
      { subject_type: 'comment', subject_id: 'c1', reason: 'hate' },
    ]);
  });

  const groupRow = (role: string | null) => ({
    group_id: 'g1',
    name: 'Porch Talk',
    description: null,
    photo_media_id: null,
    visibility: 'public',
    join_policy: 'open',
    member_count: 4,
    my_role: role,
    requested: false,
    may_read: true,
    may_post: true,
    may_join: false,
    may_leave: true,
    may_see_members: true,
  });

  test("an organizer of the post's group hides the post or a comment with a note (K89)", async () => {
    let comments = [
      commentRow('c1'),
      commentRow('c3', { author_actor_id: 'a3', author_name: 'Mae Doucet' }),
    ];
    const { client, calls } = fakeClient({
      get_post: () => ok([postRow({ group_id: 'g1' })]),
      list_comments: () => ok(comments),
      group_view: () => ok([groupRow('organizer')]),
      act: (args) => {
        const target = args.case_or_subject as { subject_id: string };
        comments = comments.filter((c) => c.comment_id !== target.subject_id);
        return ok(5);
      },
    });
    const removed = await renderHook(() => useRemovedPosts());
    const { n } = await show(client);
    await screen.findByText('Comment c1');
    expect(calls).toContainEqual(['group_view', { group: 'g1' }]);

    await fireEvent.press(moreFor("Jules Guidry's comment"));
    await fireEvent.press(await screen.findByRole('button', { name: 'Hide comment' }));
    expect(await screen.findByText('Hide this comment?')).toBeTruthy();
    await fireEvent.changeText(screen.getByLabelText('Note for the record (required)'), 'Rude');
    await fireEvent.press(screen.getByTestId('hide-confirm'));
    expect(calls).toContainEqual([
      'act',
      {
        case_or_subject: { subject_type: 'comment', subject_id: 'c1' },
        action: 'hide',
        note: 'Rude',
      },
    ]);
    await waitFor(() => expect(screen.queryByText('Comment c1')).toBeNull());
    expect(screen.getByText('Comment c3')).toBeTruthy();

    await fireEvent.press(moreFor("Rosa Fontenot's post"));
    expect(screen.getByRole('button', { name: 'Report post' })).toBeTruthy();
    await fireEvent.press(screen.getByRole('button', { name: 'Hide post' }));
    await fireEvent.changeText(screen.getByLabelText('Note for the record (required)'), 'Spam');
    await fireEvent.press(screen.getByTestId('hide-confirm'));
    expect(calls).toContainEqual([
      'act',
      { case_or_subject: { subject_type: 'post', subject_id: 'p1' }, action: 'hide', note: 'Spam' },
    ]);
    await waitFor(() => expect(n.onDeleted).toHaveBeenCalled());
    expect(removed.result.current.has('p1')).toBe(true);
  });

  test('an organizer gets no Hide on their own post or comment (K89)', async () => {
    const { client } = fakeClient({
      get_post: () => ok([postRow({ group_id: 'g1', mine: true })]),
      list_comments: () => ok([commentRow('c1', { mine: true })]),
      group_view: () => ok([groupRow('organizer')]),
    });
    await show(client);
    await screen.findByText('Comment c1');
    await fireEvent.press(moreFor("Rosa Fontenot's post"));
    expect(await screen.findByRole('button', { name: 'Delete post' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Hide post' })).toBeNull();
    await fireEvent.press(screen.getByRole('button', { name: 'Close' }));
    await fireEvent.press(moreFor("Jules Guidry's comment"));
    expect(await screen.findByRole('button', { name: 'Delete comment' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Hide comment' })).toBeNull();
  });

  test("a member of the post's group gets no Hide (K89)", async () => {
    const { client, calls } = fakeClient({
      get_post: () => ok([postRow({ group_id: 'g1' })]),
      list_comments: () => ok([commentRow('c1')]),
      group_view: () => ok([groupRow('member')]),
    });
    await show(client);
    await screen.findByText('Comment c1');
    expect(calls).toContainEqual(['group_view', { group: 'g1' }]);
    await fireEvent.press(moreFor("Rosa Fontenot's post"));
    expect(await screen.findByRole('button', { name: 'Report post' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Hide post' })).toBeNull();
    await fireEvent.press(screen.getByRole('button', { name: 'Close' }));
    await fireEvent.press(moreFor("Jules Guidry's comment"));
    expect(await screen.findByRole('button', { name: 'Report comment' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Hide comment' })).toBeNull();
  });

  test('a post outside groups offers no Hide', async () => {
    const { client, calls } = fakeClient({});
    await show(client);
    await screen.findByText('Comment c1');
    await fireEvent.press(moreFor("Rosa Fontenot's post"));
    expect(screen.queryByRole('button', { name: 'Hide post' })).toBeNull();
    expect(calls.some(([name]) => name === 'group_view')).toBe(false);
  });

  test('deleting my post asks first, then leaves the screen and drops it elsewhere', async () => {
    const { client, calls } = fakeClient({
      get_post: () => ok([postRow({ mine: true })]),
      delete_post: () => ok(null),
    });
    const removed = await renderHook(() => useRemovedPosts());
    const { n } = await show(client);
    await screen.findByText('Comment c1');
    await fireEvent.press(moreFor("Rosa Fontenot's post"));
    expect(screen.queryByRole('button', { name: 'Report post' })).toBeNull();
    await fireEvent.press(screen.getByRole('button', { name: 'Delete post' }));
    expect(await screen.findByText('Delete this post?')).toBeTruthy();
    expect(calls.some(([name]) => name === 'delete_post')).toBe(false);
    await fireEvent.press(screen.getByTestId('post-delete-confirm'));
    expect(calls).toContainEqual(['delete_post', { post: 'p1' }]);
    expect(n.onDeleted).toHaveBeenCalled();
    expect(removed.result.current.has('p1')).toBe(true);
  });

  test('a refused post delete stays on the screen and says why', async () => {
    const { client } = fakeClient({
      get_post: () => ok([postRow({ mine: true })]),
      delete_post: () => err('network'),
    });
    const removed = await renderHook(() => useRemovedPosts());
    const { n } = await show(client);
    await screen.findByText('Comment c1');
    await fireEvent.press(moreFor("Rosa Fontenot's post"));
    await fireEvent.press(screen.getByRole('button', { name: 'Delete post' }));
    await fireEvent.press(await screen.findByTestId('post-delete-confirm'));
    expect(await screen.findByText(/You seem to be offline/)).toBeTruthy();
    expect(n.onDeleted).not.toHaveBeenCalled();
    expect(removed.result.current.has('p1')).toBe(false);
  });

  test('deleting my comment asks first, removes it at once, and puts it back if refused', async () => {
    let release: (r: Result<unknown>) => void = () => undefined;
    const { client, calls } = fakeClient({
      list_comments: () => ok([commentRow('c1', { mine: true }), commentRow('c2')]),
      delete_comment: () => new Promise((r) => (release = r)),
    });
    await show(client);
    await screen.findByText('Comment c1');
    await fireEvent.press(screen.getAllByTestId('comment-item-more')[0]!);
    expect(screen.queryByRole('button', { name: 'Report comment' })).toBeNull();
    await fireEvent.press(screen.getByRole('button', { name: 'Delete comment' }));
    expect(await screen.findByText('Delete this comment?')).toBeTruthy();
    await fireEvent.press(screen.getByTestId('post-delete-confirm'));
    expect(calls).toContainEqual(['delete_comment', { comment: 'c1' }]);
    expect(screen.queryByText('Comment c1')).toBeNull();
    expect(screen.getByTestId('feed-item-comments')).toHaveTextContent('1');
    await act(async () => release(err('network')));
    expect(await screen.findByText('Comment c1')).toBeTruthy();
    expect(screen.getByTestId('feed-item-comments')).toHaveTextContent('2');
    expect(screen.getAllByTestId('comment-item')).toHaveLength(2);
  });

  test('a refresh that started before my comment was deleted does not bring it back', async () => {
    let release: (r: Result<unknown>) => void = () => undefined;
    let hold = false;
    let deleted = false;
    const rows = () => [...(deleted ? [] : [commentRow('c1', { mine: true })]), commentRow('c2')];
    const { client } = fakeClient({
      get_post: () => ok([postRow({ comment_count: deleted ? 1 : 2 })]),
      list_comments: () => (hold ? new Promise((r) => (release = r)) : ok(rows())),
      delete_comment: () => ((deleted = true), ok(null)),
    });
    await show(client);
    await screen.findByText('Comment c1');
    hold = true;
    const list = screen.getByTestId('post-comments');
    let refreshed: unknown;
    await act(async () => {
      refreshed = list.props.refreshControl.props.onRefresh();
    });
    hold = false;
    await fireEvent.press(screen.getAllByTestId('comment-item-more')[0]!);
    await fireEvent.press(screen.getByRole('button', { name: 'Delete comment' }));
    await fireEvent.press(await screen.findByTestId('post-delete-confirm'));
    await waitFor(() => expect(screen.queryByText('Comment c1')).toBeNull());
    await act(async () => {
      release(ok([commentRow('c1', { mine: true }), commentRow('c2')]));
      await refreshed;
    });
    expect(screen.queryByText('Comment c1')).toBeNull();
    expect(screen.getAllByTestId('comment-item')).toHaveLength(1);
    expect(screen.getByTestId('feed-item-comments')).toHaveTextContent('1');
  });

  test('a refresh that brings back a comment whose delete is out loses it when the delete succeeds', async () => {
    let release: (r: Result<unknown>) => void = () => undefined;
    const { client } = fakeClient({
      list_comments: () => ok([commentRow('c1', { mine: true }), commentRow('c2')]),
      delete_comment: () => new Promise((r) => (release = r)),
    });
    await show(client);
    await screen.findByText('Comment c1');
    await fireEvent.press(screen.getAllByTestId('comment-item-more')[0]!);
    await fireEvent.press(screen.getByRole('button', { name: 'Delete comment' }));
    await fireEvent.press(await screen.findByTestId('post-delete-confirm'));
    expect(screen.queryByText('Comment c1')).toBeNull();
    // The refresh reads before the delete commits, so it brings the comment back.
    const list = screen.getByTestId('post-comments');
    await act(async () => list.props.refreshControl.props.onRefresh());
    expect(await screen.findByText('Comment c1')).toBeTruthy();
    expect(screen.getByTestId('feed-item-comments')).toHaveTextContent('2');
    await act(async () => release(ok(null)));
    expect(screen.queryByText('Comment c1')).toBeNull();
    expect(screen.getAllByTestId('comment-item')).toHaveLength(1);
    expect(screen.getByTestId('feed-item-comments')).toHaveTextContent('1');
  });

  test("a pull to refresh dropped by my new comment reads once more, so others' comments show", async () => {
    let release: (r: Result<unknown>) => void = () => undefined;
    let hold = false;
    let added = false;
    const mine = commentRow('c9', { mine: true, author_actor_id: 'me', text: 'See you there' });
    const { client, calls } = fakeClient({
      get_post: () => ok([postRow({ comment_count: added ? 3 : 1 })]),
      list_comments: () =>
        hold
          ? new Promise((r) => (release = r))
          : ok(added ? [commentRow('c1'), commentRow('c5'), mine] : [commentRow('c1')]),
      add_comment: () => {
        added = true;
        return ok([{ comment_id: 'c9', state: 'published', reason: null }]);
      },
    });
    await show(client);
    await screen.findByText('Comment c1');
    hold = true;
    const list = screen.getByTestId('post-comments');
    let refreshed: unknown;
    await act(async () => {
      refreshed = list.props.refreshControl.props.onRefresh();
    });
    hold = false;
    await fireEvent.changeText(screen.getByTestId('comment-input'), 'See you there');
    await fireEvent.press(screen.getByTestId('comment-send'));
    expect(await screen.findByText('See you there')).toBeTruthy();
    const reads = calls.filter(([name]) => name === 'list_comments').length;
    // The held answer predates my comment, so it is dropped and the list read again.
    await act(async () => {
      release(ok([commentRow('c1')]));
      await refreshed;
    });
    expect(calls.filter(([name]) => name === 'list_comments')).toHaveLength(reads + 1);
    expect(screen.getByText('Comment c5')).toBeTruthy();
    expect(screen.getAllByText('See you there')).toHaveLength(1);
    expect(screen.getAllByTestId('comment-item')).toHaveLength(3);
    expect(screen.getByTestId('feed-item-comments')).toHaveTextContent('3');
    expect(list.props.refreshControl.props.refreshing).toBe(false);
  });

  test('editing my post saves the text and language and marks it Edited', async () => {
    const { client, calls } = fakeClient({
      get_post: () => ok([postRow({ mine: true })]),
      edit_post: () => ok([{ post_id: 'p1', state: 'published', reason: null }]),
    });
    const onEdit = jest.fn();
    await renderHook(() => usePostEdits(onEdit));
    await show(client);
    await screen.findByText('Comment c1');
    await fireEvent.press(moreFor("Rosa Fontenot's post"));
    await fireEvent.press(screen.getByRole('button', { name: 'Edit post' }));
    const field = await screen.findByTestId('post-edit-text');
    expect(field.props.value).toBe('Dance at the hall on Saturday.');
    // It scrolls, so Save can be reached above the keyboard.
    expect(screen.getByTestId('sheet-scroll')).toBeTruthy();
    await fireEvent.changeText(field, 'Dance moved to Sunday.');
    await fireEvent.press(screen.getByTestId('post-edit-language-fr'));
    await fireEvent.press(screen.getByTestId('post-edit-save'));
    expect(calls).toContainEqual([
      'edit_post',
      { post: 'p1', text: 'Dance moved to Sunday.', content_language: 'fr' },
    ]);
    expect(await screen.findByText('Dance moved to Sunday.')).toBeTruthy();
    expect(screen.getByText(/Edited/)).toBeTruthy();
    expect(screen.queryByTestId('post-edit-text')).toBeNull();
    // Home and profiles under this screen are told, so they show it too.
    expect(onEdit).toHaveBeenCalledWith(
      'p1',
      expect.objectContaining({ text: 'Dance moved to Sunday.', contentLanguage: 'fr' }),
    );
  });

  test('my post can be changed to Spanish, and a Spanish post opens as Spanish', async () => {
    const { client, calls } = fakeClient({
      get_post: () => ok([postRow({ mine: true })]),
      edit_post: () => ok([{ post_id: 'p1', state: 'published', reason: null }]),
    });
    await show(client);
    await screen.findByText('Comment c1');
    await fireEvent.press(moreFor("Rosa Fontenot's post"));
    await fireEvent.press(screen.getByRole('button', { name: 'Edit post' }));
    await fireEvent.press(await screen.findByTestId('post-edit-language-es'));
    await fireEvent.press(screen.getByTestId('post-edit-save'));
    expect(calls).toContainEqual(['edit_post', { post: 'p1', content_language: 'es' }]);
    expect(await screen.findByText('Spanish')).toBeTruthy();
    await fireEvent.press(moreFor("Rosa Fontenot's post"));
    await fireEvent.press(screen.getByRole('button', { name: 'Edit post' }));
    expect(
      (await screen.findByTestId('post-edit-language-es')).props.accessibilityState,
    ).toMatchObject({ checked: true });
  });

  test('an edit sends only what changed, and Save waits for a change', async () => {
    const { client, calls } = fakeClient({
      get_post: () => ok([postRow({ mine: true })]),
      edit_post: () => ok([{ post_id: 'p1', state: 'published', reason: null }]),
    });
    await show(client);
    await screen.findByText('Comment c1');
    await fireEvent.press(moreFor("Rosa Fontenot's post"));
    await fireEvent.press(screen.getByRole('button', { name: 'Edit post' }));
    const save = await screen.findByTestId('post-edit-save');
    expect(save.props.accessibilityState).toMatchObject({ disabled: true });
    // Typing the same text back is no change either.
    await fireEvent.changeText(
      screen.getByTestId('post-edit-text'),
      'Dance at the hall on Saturday. ',
    );
    expect(screen.getByTestId('post-edit-save').props.accessibilityState).toMatchObject({
      disabled: true,
    });
    await fireEvent.press(screen.getByTestId('post-edit-language-fr'));
    await fireEvent.press(screen.getByTestId('post-edit-save'));
    expect(calls.filter(([name]) => name === 'edit_post')).toEqual([
      ['edit_post', { post: 'p1', content_language: 'fr' }],
    ]);
    expect(await screen.findByText('Dance at the hall on Saturday.')).toBeTruthy();
  });

  test('a refused comment delete puts it back only if a refresh has not already', async () => {
    let release: (r: Result<unknown>) => void = () => undefined;
    const { client } = fakeClient({
      list_comments: () => ok([commentRow('c1', { mine: true }), commentRow('c2')]),
      delete_comment: () => new Promise((r) => (release = r)),
    });
    await show(client);
    await screen.findByText('Comment c1');
    await fireEvent.press(screen.getAllByTestId('comment-item-more')[0]!);
    await fireEvent.press(screen.getByRole('button', { name: 'Delete comment' }));
    await fireEvent.press(await screen.findByTestId('post-delete-confirm'));
    expect(screen.queryByText('Comment c1')).toBeNull();
    // A pull to refresh while the delete is out brings it back from the server.
    const list = screen.getByTestId('post-comments');
    await act(async () => list.props.refreshControl.props.onRefresh());
    expect(await screen.findByText('Comment c1')).toBeTruthy();
    await act(async () => release(err('network')));
    expect(screen.getAllByTestId('comment-item')).toHaveLength(2);
    expect(screen.getByTestId('feed-item-comments')).toHaveTextContent('2');
  });

  test('my held post shows the held note', async () => {
    const { client } = fakeClient({ get_post: () => ok([postRow({ mine: true, state: 'held' })]) });
    await show(client);
    expect(await screen.findByText(/Only you can see this for now/)).toBeTruthy();
  });

  test('loads more comments on request', async () => {
    const first = Array.from({ length: 30 }, (_, i) => commentRow(`c${i}`));
    const { client, calls } = fakeClient({
      list_comments: (args) => ok(args.cursor_id ? [commentRow('c30')] : first),
    });
    await show(client);
    await screen.findByText('Comment c0');
    await fireEvent.press(screen.getByRole('button', { name: 'Show more comments' }));
    expect(calls).toContainEqual([
      'list_comments',
      { post: 'p1', page_size: 30, cursor_at: '2026-12-10T11:30:00Z', cursor_id: 'c29' },
    ]);
    // The list draws rows as it scrolls; scroll to the end to see the new one.
    const list = screen.getByTestId('post-comments');
    await fireEvent(list, 'layout', { nativeEvent: { layout: { height: 800, width: 390 } } });
    await fireEvent(list, 'contentSizeChange', 390, 6000);
    await fireEvent.scroll(list, {
      nativeEvent: {
        contentOffset: { y: 5000 },
        contentSize: { height: 6000, width: 390 },
        layoutMeasurement: { height: 800, width: 390 },
      },
    });
    expect(await screen.findByText('Comment c30')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Show more comments' })).toBeNull();
  });

  test('my new comment stays after older ones that Show more loads, with no copy', async () => {
    const first = Array.from({ length: 30 }, (_, i) => commentRow(`c${i}`));
    const { client } = fakeClient({
      list_comments: (args) =>
        ok(
          args.cursor_id
            ? [commentRow('c30'), commentRow('c99', { text: 'Mine', mine: true })]
            : first,
        ),
      add_comment: () => ok([{ comment_id: 'c99', state: 'published', reason: null }]),
    });
    await show(client);
    await screen.findByText('Comment c0');
    await fireEvent.changeText(screen.getByTestId('comment-input'), 'Mine');
    await fireEvent.press(screen.getByTestId('comment-send'));
    await fireEvent.press(screen.getByRole('button', { name: 'Show more comments' }));
    const list = screen.getByTestId('post-comments');
    await fireEvent(list, 'layout', { nativeEvent: { layout: { height: 800, width: 390 } } });
    await fireEvent(list, 'contentSizeChange', 390, 6000);
    await fireEvent.scroll(list, {
      nativeEvent: {
        contentOffset: { y: 5000 },
        contentSize: { height: 6000, width: 390 },
        layoutMeasurement: { height: 800, width: 390 },
      },
    });
    await screen.findByText('Comment c30');
    const tail = screen.getAllByText(/^(Comment c29|Comment c30|Mine)$/);
    expect(tail.map((t) => t.props.children)).toEqual(['Comment c29', 'Comment c30', 'Mine']);
  });

  test.each(['invalid', 'not_found'])('a post the server answers %s for is gone', async (code) => {
    const { client } = fakeClient({ get_post: () => err(code) });
    await show(client);
    expect(await screen.findByText("This post isn't available")).toBeTruthy();
  });

  test('another refusal of the post offers Try again', async () => {
    const { client } = fakeClient({ get_post: () => err('network') });
    await show(client);
    expect(await screen.findByRole('button', { name: 'Try again' })).toBeTruthy();
  });

  test('a deleted or hidden post says it is not available', async () => {
    const { client } = fakeClient({ get_post: () => ok([]) });
    const { n } = await show(client);
    expect(await screen.findByText("This post isn't available")).toBeTruthy();
    expect(screen.queryByTestId('comment-input')).toBeNull();
    await fireEvent.press(screen.getAllByRole('button', { name: 'Back' })[1]!);
    expect(n.onBack).toHaveBeenCalled();
  });

  test("a private group's card that fails to load says why and offers Try again", async () => {
    let answer: Result<unknown> = err('network');
    const { client } = fakeClient({
      get_post: () => ok([postRow({ unavailable: 'private_group', group_id: 'g1' })]),
      group_view: () => answer,
    });
    await show(client);
    await screen.findByText(/You seem to be offline/);
    answer = ok([
      {
        group_id: 'g1',
        name: 'Fiddle Circle',
        description: null,
        photo_media_id: null,
        visibility: 'private',
        join_policy: 'open',
        member_count: 12,
        my_role: null,
        requested: false,
        may_read: false,
        may_post: false,
        may_join: true,
        may_leave: false,
        may_see_members: false,
      },
    ]);
    await fireEvent.press(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('Fiddle Circle')).toBeTruthy();
  });

  test('a private group that is not found shows the private note without a card', async () => {
    const { client } = fakeClient({
      get_post: () => ok([postRow({ unavailable: 'private_group', group_id: 'g1' })]),
      group_view: () => err('not_found'),
    });
    await show(client);
    expect(await screen.findByText('This post is in a private group')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
    expect(screen.queryByTestId('private-group-card')).toBeNull();
  });

  test('a private-group post shows the group card, not the post; Join shows the post', async () => {
    let member = false;
    const { client, calls } = fakeClient({
      get_post: () =>
        ok([
          member
            ? postRow({ group_id: 'g1' })
            : postRow({ unavailable: 'private_group', group_id: 'g1', text: null }),
        ]),
      group_view: () =>
        ok([
          {
            group_id: 'g1',
            name: 'Fiddle Circle',
            description: 'Tunes on Tuesdays.',
            photo_media_id: null,
            visibility: 'private',
            join_policy: 'open',
            member_count: 12,
            my_role: null,
            requested: false,
            may_read: false,
            may_post: false,
            may_join: true,
            may_leave: false,
            may_see_members: false,
          },
        ]),
      join: () => {
        member = true;
        return ok('joined');
      },
    });
    await show(client);
    expect(await screen.findByText('Fiddle Circle')).toBeTruthy();
    expect(screen.getByText('Private group')).toBeTruthy();
    expect(screen.getByText('Members: 12')).toBeTruthy();
    expect(screen.queryByText('Dance at the hall on Saturday.')).toBeNull();
    expect(screen.queryByTestId('comment-input')).toBeNull();
    await fireEvent.press(screen.getByRole('button', { name: 'Join group' }));
    expect(calls).toContainEqual(['join', { group: 'g1' }]);
    expect(await screen.findByText('Dance at the hall on Saturday.')).toBeTruthy();
  });

  test('a private group that approves members takes a request', async () => {
    let asked = false;
    const { client } = fakeClient({
      get_post: () => ok([postRow({ unavailable: 'private_group', group_id: 'g1' })]),
      group_view: () =>
        ok([
          {
            group_id: 'g1',
            name: 'Fiddle Circle',
            description: null,
            photo_media_id: null,
            visibility: 'private',
            join_policy: 'approval',
            member_count: 12,
            my_role: null,
            requested: asked,
            may_read: false,
            may_post: false,
            may_join: !asked,
            may_leave: false,
            may_see_members: false,
          },
        ]),
      join: () => {
        asked = true;
        return ok('requested');
      },
    });
    await show(client);
    await fireEvent.press(await screen.findByRole('button', { name: 'Ask to join' }));
    expect(await screen.findByRole('button', { name: 'Requested' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Ask to join' })).toBeNull();
  });

  test('no post offers Share while share links are off', async () => {
    const { client } = fakeClient({});
    await show(client);
    await screen.findByText('Comment c1');
    expect(screen.queryByTestId('feed-item-share')).toBeNull();
    const actions = screen.getByTestId('feed-item').props.accessibilityActions;
    expect(actions.map((a: { name: string }) => a.name)).not.toContain('share');
  });

  test("Share asks the server again, then opens the share sheet with the post's link", async () => {
    mockShareOn = true;
    const id = '3f1c2b9e-8a4d-4c1e-9b2a-7d6e5f4a3b21';
    shareSheet.mockResolvedValue(ok('shared'));
    const { client, calls } = fakeClient({ get_post: () => ok([postRow({ post_id: id })]) });
    await show(client);
    await screen.findByText('Comment c1');
    await fireEvent.press(screen.getByRole('button', { name: "Share Rosa Fontenot's post" }));
    await waitFor(() =>
      expect(shareSheet).toHaveBeenCalledWith(`https://links.nouzot.app/p/${id}`),
    );
    expect(calls.filter(([name]) => name === 'get_post')).toHaveLength(2);
    expect(screen.queryByText('Link copied.')).toBeNull();
  });

  test('on the web a copied link says so; a failed share says why', async () => {
    mockShareOn = true;
    const id = '3f1c2b9e-8a4d-4c1e-9b2a-7d6e5f4a3b21';
    shareSheet.mockResolvedValueOnce(ok('copied')).mockResolvedValueOnce(err('share_failed'));
    const { client } = fakeClient({ get_post: () => ok([postRow({ post_id: id })]) });
    await show(client);
    await screen.findByText('Comment c1');
    const share = screen.getByRole('button', { name: "Share Rosa Fontenot's post" });
    await fireEvent.press(share);
    expect(await screen.findByText('Link copied.')).toBeTruthy();
    await fireEvent.press(share);
    expect(await screen.findByText("Sharing didn't open. Try again.")).toBeTruthy();
    expect(screen.queryByText('Link copied.')).toBeNull();
  });

  test('a post in a private group has no Share button, even for a member', async () => {
    mockShareOn = true;
    const { client } = fakeClient({
      get_post: () => ok([postRow({ group_id: 'g1', shareable: false })]),
    });
    await show(client);
    await screen.findByText('Comment c1');
    expect(screen.queryByTestId('feed-item-share')).toBeNull();
    expect(
      screen
        .getByTestId('feed-item')
        .props.accessibilityActions.some((a: { name: string }) => a.name === 'share'),
    ).toBe(false);
  });

  test('every control is named and large enough', async () => {
    const { client } = fakeClient({ get_post: () => ok([postRow({ mine: true })]) });
    const { view } = await show(client);
    await screen.findByText('Comment c1');
    const tree = view.toJSON();
    expect(unlabeledControls(tree)).toEqual([]);
    expect(smallTouchTargets(tree)).toEqual([]);
  });

  test("an article's post shows the article, Read article, and the post's comments", async () => {
    const preview = { headline: 'Boats', published_at: '2026-12-10', url: 'https://example.com/a' };
    const article = {
      text: null,
      subject_type: 'article',
      subject_id: 's1',
      subject_preview: preview,
    };
    const { client } = fakeClient({
      get_post: () => ok([postRow(article)]),
      list_article_sections: () => ok([]),
    });
    await show(client);
    expect(await screen.findByText('Read article')).toBeTruthy();
    expect(screen.getByRole('header', { name: 'Article' })).toBeTruthy();
    expect(screen.getByText('Comment c1')).toBeTruthy();
    expect(screen.getAllByText('Boats')).toHaveLength(1);
  });

  test("an event's post shows the event, Going and Add to calendar, above the post's comments", async () => {
    const soon = new Date(Date.now() + 7 * 86_400_000).toISOString();
    const event = {
      text: null,
      subject_type: 'event',
      subject_id: 'e1',
      subject_preview: { title: 'Bal de maison', starts_at: soon },
    };
    const eventRow = {
      event_id: 'e1',
      post_id: 'p1',
      organizer_actor_id: 'a1',
      organizer_kind: 'member',
      organizer_name: 'Rosa Fontenot',
      title: 'Bal de maison',
      starts_at: soon,
      ends_at: null,
      time_zone: 'America/Chicago',
      event_mode: 'in_person',
      place: 'Hall',
      state: 'scheduled',
      going_count: 2,
      going: false,
      mine: true,
    };
    const { client, calls } = fakeClient({
      get_post: () => ok([postRow(event)]),
      get_event: () => ok([eventRow]),
    });
    const { n } = await show(client);
    expect(await screen.findByTestId('event-detail')).toBeTruthy();
    expect(screen.getByRole('header', { name: 'Event' })).toBeTruthy();
    expect(screen.getByText('Add to calendar')).toBeTruthy();
    expect(screen.getByText('Comment c1')).toBeTruthy();
    // The event's card names it; the post below doesn't repeat the title.
    expect(screen.getAllByText('Bal de maison')).toHaveLength(1);
    expect(calls).toContainEqual(['get_event', { event: 'e1' }]);
    await fireEvent.press(screen.getByLabelText('Organized by Rosa Fontenot'));
    expect(n.onOpenAuthor).toHaveBeenCalledWith('a1');
    // Its organizer opens the edit screen from here (K85).
    await fireEvent.press(screen.getByTestId('event-edit'));
    expect(n.onEditEvent).toHaveBeenCalledWith('e1');
  });

  describe("my event's post", () => {
    const DAY = 86_400_000;
    const subject = {
      subject_type: 'event',
      subject_id: 'e1',
      subject_preview: { title: 'Dance' },
    };
    const eventRow = (over: Record<string, unknown> = {}) => ({
      event_id: 'e1',
      post_id: 'p1',
      organizer_actor_id: 'a1',
      organizer_kind: 'member',
      organizer_name: 'Rosa Fontenot',
      title: 'Dance',
      starts_at: new Date(Date.now() + 7 * DAY).toISOString(),
      ends_at: null,
      time_zone: 'America/Chicago',
      event_mode: 'in_person',
      place: 'Hall',
      state: 'scheduled',
      going_count: 0,
      going: false,
      mine: true,
      ...over,
    });
    const post = () => ok([postRow({ ...subject, mine: true })]);
    const more = () =>
      screen.queryByRole('button', { name: "More options for Rosa Fontenot's post" });

    test('has no menu while the event is on: Edit and Cancel are on its card', async () => {
      const { client } = fakeClient({ get_post: post, get_event: () => ok([eventRow()]) });
      await show(client);
      await screen.findByText('Comment c1');
      expect(await screen.findByTestId('event-cancel')).toBeTruthy();
      expect(more()).toBe(null);
      // The body's screen reader actions don't offer it either.
      const actions = screen.getByTestId('feed-item').props.accessibilityActions;
      expect(actions.map((a: { name: string }) => a.name)).not.toContain('more');
      // A comment keeps its menu.
      expect(moreFor("Jules Guidry's comment")).toBeTruthy();
    });

    test('has none when the event could not be read', async () => {
      const { client } = fakeClient({ get_post: post, get_event: () => err('network') });
      await show(client);
      await screen.findByText('Comment c1');
      expect(more()).toBe(null);
    });

    test('can be deleted, not edited, right after Cancel event', async () => {
      let state = 'scheduled';
      const { client, calls } = fakeClient({
        // The post's own copy still says scheduled, as it did when the screen opened.
        get_post: post,
        get_event: () => ok([eventRow({ state })]),
        cancel_event: () => {
          state = 'cancelled';
          return ok(null);
        },
        delete_post: () => ok(null),
      });
      const { n } = await show(client);
      await fireEvent.press(await screen.findByTestId('event-cancel'));
      expect(more()).toBe(null);
      await fireEvent.press(screen.getByRole('button', { name: 'Yes, cancel it' }));
      await fireEvent.press(
        await screen.findByRole('button', { name: "More options for Rosa Fontenot's post" }),
      );
      expect(await screen.findByRole('button', { name: 'Delete post' })).toBeTruthy();
      expect(screen.queryByRole('button', { name: 'Edit post' })).toBe(null);
      await fireEvent.press(screen.getByRole('button', { name: 'Delete post' }));
      await fireEvent.press(await screen.findByTestId('post-delete-confirm'));
      await waitFor(() => expect(n.onDeleted).toHaveBeenCalled());
      expect(calls).toContainEqual(['delete_post', { post: 'p1' }]);
    });

    test('can be deleted when the event is over, and a refusal says to try later', async () => {
      const past = new Date(Date.now() - DAY).toISOString();
      const { client } = fakeClient({
        get_post: post,
        get_event: () => ok([eventRow({ starts_at: past })]),
        delete_post: () => err('invalid'),
      });
      const { n } = await show(client);
      await fireEvent.press(
        await screen.findByRole('button', { name: "More options for Rosa Fontenot's post" }),
      );
      expect(screen.queryByRole('button', { name: 'Edit post' })).toBe(null);
      await fireEvent.press(await screen.findByRole('button', { name: 'Delete post' }));
      await fireEvent.press(await screen.findByTestId('post-delete-confirm'));
      expect(await screen.findByText(/^This post can't be deleted yet\./)).toBeTruthy();
      expect(n.onDeleted).not.toHaveBeenCalled();
    });
  });

  test("someone else's event post still offers Report", async () => {
    const event = { subject_type: 'event', subject_id: 'e1', subject_preview: { title: 'Dance' } };
    const { client } = fakeClient({ get_post: () => ok([postRow(event)]) });
    await show(client);
    await screen.findByText('Comment c1');
    await fireEvent.press(moreFor("Rosa Fontenot's post"));
    expect(await screen.findByRole('button', { name: 'Report post' })).toBeTruthy();
  });

  test('without a client it says the app is not set up', async () => {
    await render(<PostDetail client={null} postId="p1" {...nav()} />);
    expect(screen.getByText("Sign-in isn't set up in this build yet.")).toBeTruthy();
  });
});
