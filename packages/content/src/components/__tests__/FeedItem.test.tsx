import { err, ok } from '@kv/kernel';
import { openExternal } from '@kv/kernel/native';
import { setUiLanguage } from '@kv/localization';
import { act, configure, fireEvent, render, screen } from '@testing-library/react-native';
import { Platform, StyleSheet, type ImageStyle } from 'react-native';
import type { JsonElement } from 'test-renderer';

import {
  hostElements,
  smallTouchTargets,
  unlabeledControls,
} from '../../../../../tools/jest/a11y-helpers';
import { withLikeToggled, type Post } from '../../index';
import { ageText, FeedItem, type FeedItemProps } from '../../native';

// The item's parts are hidden from screen readers (the item speaks as one), so
// queries look at them too; the a11y test checks what a reader can reach.
configure({ defaultIncludeHiddenElements: true });

jest.mock('@kv/kernel/native', () => ({ shareUrl: jest.fn(), openExternal: jest.fn() }));
const openPage = openExternal as jest.MockedFunction<typeof openExternal>;

const NOW = new Date('2026-12-10T12:00:00Z');

const post: Post = {
  id: 'p1',
  authorActorId: 'a1',
  text: 'Gumbo night at the hall on Friday.',
  photoMediaIds: [],
  linkUrl: null,
  linkTitle: null,
  groupId: null,
  contentLanguage: 'lou',
  state: 'published',
  subject: null,
  createdAt: '2026-12-10T11:55:00Z',
  editedAt: null,
  mine: false,
  commentCount: 4,
  reactions: { like: 2, love: 1 },
  myReaction: null,
};

async function show(over: Partial<FeedItemProps> = {}) {
  const props: FeedItemProps = {
    post,
    author: { kind: 'member', name: 'Ada Broussard', hidden: false },
    now: NOW,
    onOpen: jest.fn(),
    onToggleLike: jest.fn(),
    onOpenAuthor: jest.fn(),
    ...over,
  };
  return { props, view: await render(<FeedItem {...props} />) };
}

// Elements a screen reader can land on: accessible ones not inside a hidden subtree.
function focusable(node: JsonElement | JsonElement[] | null): JsonElement[] {
  const out: JsonElement[] = [];
  const walk = (el: JsonElement) => {
    const p = el.props as Record<string, unknown>;
    if (p.accessibilityElementsHidden || String(p.importantForAccessibility).startsWith('no-hide'))
      return;
    if (p.accessible) out.push(el);
    for (const c of el.children ?? []) if (typeof c !== 'string') walk(c);
  };
  for (const el of Array.isArray(node) ? node : node ? [node] : []) walk(el);
  return out;
}

describe('FeedItem', () => {
  test('shows a member author, the time, the language tag, text and counts', async () => {
    await show();
    expect(screen.getByText('Ada Broussard')).toBeTruthy();
    expect(screen.getByText('5 min ago')).toBeTruthy();
    expect(screen.getByText('Kouri-Vini')).toBeTruthy();
    expect(screen.getByText('Gumbo night at the hall on Friday.')).toBeTruthy();
    expect(screen.getByTestId('feed-item-likes')).toHaveTextContent('2');
    expect(screen.getByTestId('feed-item-comments')).toHaveTextContent('4');
    expect(screen.queryByText('Edited')).toBeNull();
  });

  test('a source item shows its page as the author, with a subject badge and title', async () => {
    await show({
      author: { kind: 'page', name: 'Parish News', hidden: false },
      post: {
        ...post,
        text: null,
        subject: { type: 'article', id: 's1', preview: { title: 'Festival dates set' } },
      },
    });
    expect(screen.getByText('Parish News')).toBeTruthy();
    expect(screen.getByTestId('feed-item-subject')).toHaveTextContent('Article');
    expect(screen.getByText('Festival dates set')).toBeTruthy();
  });

  const HEADLINE = { headline: 'Boats on the bayou' };
  test("an article's headline shows as its title", async () => {
    await show({
      author: { kind: 'page', name: 'Parish News', hidden: false },
      post: { ...post, text: null, subject: { type: 'article', id: 's1', preview: HEADLINE } },
    });
    expect(screen.getByText('Boats on the bayou')).toBeTruthy();
  });

  test("an article is read in its language; a member's post is not marked", async () => {
    await show({
      author: { kind: 'page', name: 'Parish News', hidden: false },
      post: { ...post, text: null, subject: { type: 'article', id: 's1', preview: HEADLINE } },
    });
    expect(screen.getByTestId('feed-item').props.accessibilityLanguage).toBe('lou');
    await screen.unmount();
    await show();
    expect(screen.getByTestId('feed-item').props.accessibilityLanguage).toBeUndefined();
  });

  test('a post in Spanish says so', async () => {
    await show({
      author: { kind: 'member', name: 'Rosa', hidden: false },
      post: { ...post, contentLanguage: 'es' },
    });
    expect(screen.getByText('Spanish')).toBeTruthy();
  });

  test('a hidden profile shows a neutral name; an unknown language shows its code', async () => {
    await show({
      author: { kind: 'member', name: null, hidden: true },
      post: { ...post, contentLanguage: 'xx' },
    });
    expect(screen.getByText('Unavailable')).toBeTruthy();
    expect(screen.getByText('xx')).toBeTruthy();
    // No profile to open and no initials made from the neutral label.
    expect(screen.queryByTestId('feed-item-author')).toBeNull();
    expect(screen.queryByText('U')).toBeNull();
    expect(screen.getByTestId('feed-item-avatar-hidden')).toBeTruthy();
  });

  test('a member who set no name shows No name, initials and the profile link', async () => {
    const { props } = await show({
      author: { kind: 'member', name: null, hidden: false },
      onMore: jest.fn(),
    });
    expect(screen.getByText('No name')).toBeTruthy();
    expect(screen.queryByText('Unavailable')).toBeNull();
    expect(screen.queryByTestId('feed-item-avatar-hidden')).toBeNull();
    expect(screen.getByText('NN')).toBeTruthy();
    await fireEvent.press(screen.getByRole('button', { name: 'Open profile' }));
    expect(props.onOpenAuthor).toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'More options for this post' })).toBeTruthy();
  });

  test("a hidden profile's More button does not name it", async () => {
    await show({ author: { kind: 'member', name: null, hidden: true }, onMore: jest.fn() });
    expect(screen.getByRole('button', { name: 'More options for this post' })).toBeTruthy();
  });

  test('shows the Edited marker, an older date, and the held note on my held post', async () => {
    await show({
      post: {
        ...post,
        createdAt: '2026-12-01T12:00:00Z',
        editedAt: '2026-12-02T12:00:00Z',
        state: 'held',
        mine: true,
      },
    });
    expect(screen.getByText('December 1 · Edited')).toBeTruthy();
    expect(screen.getByText(/Only you can see this for now/)).toBeTruthy();
    const label = screen.getByTestId('feed-item').props.accessibilityLabel;
    expect(label).toMatch(/^Ada Broussard, December 1, in Kouri-Vini\. Edited\. Gumbo/);
    expect(label).toMatch(/Comments: 4\. Only you can see this for now/);
  });

  test('shows photos from their links, and a sand frame while a link is missing', async () => {
    await show({
      post: { ...post, photoMediaIds: ['m1', 'm2'] },
      photoUri: (id) => (id === 'm1' ? 'https://cdn.example.com/m1/feed.jpg' : null),
    });
    expect(screen.getByTestId('feed-item-photo-m1').props.source).toEqual({
      uri: 'https://cdn.example.com/m1/feed.jpg',
    });
    expect(screen.getByTestId('feed-item-photo-m2-placeholder')).toBeTruthy();
  });

  describe('photo frames', () => {
    const SHAPES: Record<string, number> = {
      tall: 3 / 4, // a phone held upright
      wide: 4 / 3,
      tower: 1 / 4,
      strip: 10,
    };
    const frames = async (ids: string[], over: Partial<FeedItemProps> = {}) => {
      await show({
        post: { ...post, photoMediaIds: ids },
        photoUri: (id) => `https://cdn.example.com/${id}/feed.jpg`,
        photoShape: (id) => SHAPES[id] ?? null,
        ...over,
      });
      return ids.map((id) => {
        const { style } = screen.getByTestId(`feed-item-photo-${id}`).props;
        const { aspectRatio, width } = StyleSheet.flatten(style) as ImageStyle;
        return [aspectRatio, width];
      });
    };

    test('one photo keeps its shape in a list', async () => {
      expect(await frames(['tall'])).toEqual([[3 / 4, '100%']]);
      await screen.unmount();
      expect(await frames(['wide'])).toEqual([[4 / 3, '100%']]);
    });

    test('a very tall or very flat photo is cut to a limit in a list', async () => {
      expect(await frames(['tower'])).toEqual([[3 / 4, '100%']]);
      await screen.unmount();
      expect(await frames(['strip'])).toEqual([[3, '100%']]);
    });

    test('several photos share a grid in a list, an odd one leading', async () => {
      expect(await frames(['tall', 'wide'])).toEqual([
        [1, '49%'],
        [1, '49%'],
      ]);
      await screen.unmount();
      expect(await frames(['tall', 'wide', 'tower'])).toEqual([
        [2, '100%'],
        [1, '49%'],
        [1, '49%'],
      ]);
      // Without this, iOS and Android give the frames no height; the web hides the fault.
      const grid = screen.getByTestId('feed-item-photo-tall').parent;
      expect(grid?.props.className).toContain('items-start');
    });

    test("the post's own screen shows every photo whole", async () => {
      const ids = ['tall', 'wide', 'tower', 'strip'];
      expect(await frames(ids, { onOpen: undefined })).toEqual(
        ids.map((id) => [SHAPES[id], '100%']),
      );
    });

    test('a photo whose shape is not known yet gets a common one', async () => {
      expect(await frames(['new'])).toEqual([[4 / 3, '100%']]);
    });
  });

  test('shows a read-only link preview with the link host', async () => {
    await show({ post: { ...post, linkUrl: 'https://www.example.org/zydeco?x=1' } });
    expect(screen.getByTestId('link-preview')).toBeTruthy();
    expect(screen.getByText('www.example.org')).toBeTruthy();
    expect(screen.queryByText('Remove link preview')).toBeNull();
  });

  test("shows the linked page's title over its host, and reads both", async () => {
    await show({
      post: { ...post, linkUrl: 'https://www.example.org/zydeco', linkTitle: 'Zydeco this week' },
    });
    expect(screen.getByText('Zydeco this week')).toBeTruthy();
    expect(screen.getByText('www.example.org')).toBeTruthy();
    expect(screen.getByTestId('feed-item').props.accessibilityLabel).toContain(
      'Link to Zydeco this week, www.example.org.',
    );
  });

  test("a long title is cut in a feed and whole on the post's own screen", async () => {
    const linked = { ...post, linkUrl: 'https://www.example.org/', linkTitle: 'T'.repeat(300) };
    await show({ post: linked });
    expect(screen.getByText('T'.repeat(300)).props.numberOfLines).toBe(2);
    expect(screen.getByTestId('feed-item').props.accessibilityLabel).toContain(
      `Link to ${'T'.repeat(140)}, www.example.org.`,
    );
    await show({ post: linked, onOpen: undefined });
    expect(screen.getByText('T'.repeat(300)).props.numberOfLines).toBeUndefined();
  });

  describe('opening the link', () => {
    const linked = {
      ...post,
      linkUrl: 'https://www.example.org/zydeco',
      linkTitle: 'Zydeco this week',
    };
    beforeEach(() => {
      openPage.mockReset().mockResolvedValue(ok(undefined));
    });

    test('the card opens the page, not the post', async () => {
      const { props, view } = await show({ post: linked });
      await fireEvent.press(screen.getByRole('button', { name: 'Open Zydeco this week' }));
      expect(openPage).toHaveBeenCalledWith('https://www.example.org/zydeco');
      expect(props.onOpen).not.toHaveBeenCalled();
      expect(smallTouchTargets(view.toJSON())).toEqual([]);
      // One element for a screen reader still; the page is one of its actions.
      expect(focusable(view.toJSON())).toHaveLength(1);
      const item = screen.getByTestId('feed-item');
      expect(item.props.accessibilityActions).toContainEqual({
        name: 'link',
        label: 'Open the link',
      });
      await fireEvent(item, 'accessibilityAction', { nativeEvent: { actionName: 'link' } });
      expect(openPage).toHaveBeenCalledTimes(2);
    });

    test('a post that is only a link keeps a part that opens the post', async () => {
      const { props } = await show({ post: { ...linked, text: null, linkTitle: null } });
      await fireEvent.press(screen.getByText('https://www.example.org/zydeco'));
      expect(props.onOpen).toHaveBeenCalledTimes(1);
      expect(openPage).not.toHaveBeenCalled();
      expect(screen.getByRole('button', { name: 'Open www.example.org' })).toBeTruthy();
    });

    test.each([
      ['https://bank.example:x@other.example/a', 'other.example'],
      ['https://www.example.org:8443/a@b', 'www.example.org'],
      ['https:///other.example/@bank.example', 'other.example'],
      ['https://\\other.example/@bank.example', 'other.example'],
      ['http:////other.example?x=@bank.example', 'other.example'],
    ])('the card names the site %s goes to', async (linkUrl, site) => {
      await show({ post: { ...linked, linkUrl, linkTitle: null } });
      expect(screen.getByText(site).props.numberOfLines).toBeUndefined();
      expect(screen.getByRole('button', { name: `Open ${site}` })).toBeTruthy();
    });

    test('a page that cannot be opened says so, on that post only', async () => {
      openPage.mockResolvedValue(err('open_failed'));
      const { props, view } = await show({ post: linked });
      await fireEvent.press(screen.getByTestId('feed-item-link'));
      expect(await screen.findByRole('alert')).toHaveTextContent('The link could not be opened.');
      await view.rerender(<FeedItem {...props} post={{ ...linked, id: 'p2' }} />);
      expect(screen.queryByRole('alert')).toBeNull();
    });
  });

  test('the heart shows my reaction in red and calls back on press', async () => {
    const { props } = await show({ post: { ...post, myReaction: 'like' } });
    const heart = screen.getByTestId('feed-item-like');
    expect(heart.props.accessibilityRole).toBe('togglebutton');
    expect(heart.props.accessibilityState).toEqual({ checked: true });
    expect(heart.props.accessibilityLabel).toBe("Remove like from Ada Broussard's post");
    await fireEvent.press(heart);
    expect(props.onToggleLike).toHaveBeenCalled();
    await fireEvent.press(screen.getByTestId('feed-item'));
    expect(props.onOpen).toHaveBeenCalled();
  });

  test('is one accessible element that names the post and offers its actions', async () => {
    const { props, view } = await show();
    const tree = view.toJSON();
    const [item, ...others] = focusable(tree);
    expect(others.map((o) => o.props.accessibilityLabel)).toEqual([]);
    expect(item?.props.accessibilityLabel).toBe(
      'Ada Broussard, 5 min ago, in Kouri-Vini. Gumbo night at the hall on Friday. Likes: 2. Comments: 4.',
    );
    expect(item?.props.accessibilityActions).toEqual([
      { name: 'activate' },
      { name: 'like', label: 'Like' },
      { name: 'author', label: 'Open profile' },
    ]);
    const el = screen.getByTestId('feed-item');
    await fireEvent(el, 'accessibilityAction', { nativeEvent: { actionName: 'like' } });
    await fireEvent(el, 'accessibilityAction', { nativeEvent: { actionName: 'author' } });
    await fireEvent(el, 'accessibilityAction', { nativeEvent: { actionName: 'activate' } });
    expect(props.onToggleLike).toHaveBeenCalledTimes(1);
    expect(props.onOpenAuthor).toHaveBeenCalledTimes(1);
    expect(props.onOpen).toHaveBeenCalledTimes(1);
    expect(smallTouchTargets(tree)).toEqual([]);
    expect(unlabeledControls(tree)).toEqual([]);
    expect(hostElements(tree).length).toBeGreaterThan(0);
  });

  test('offers Remove like when I liked, and no author action for a hidden profile', async () => {
    await show({
      post: { ...post, myReaction: 'like' },
      author: { kind: 'member', name: null, hidden: true },
    });
    expect(screen.getByTestId('feed-item').props.accessibilityActions).toEqual([
      { name: 'activate' },
      { name: 'like', label: 'Remove like' },
    ]);
  });

  test('on its own screen: no open action, a More button and a More action', async () => {
    const onMore = jest.fn();
    const { view } = await show({ onOpen: undefined, onMore });
    const el = screen.getByTestId('feed-item');
    expect(el.props.accessibilityRole).not.toBe('button');
    expect(el.props.accessibilityActions).toEqual([
      { name: 'like', label: 'Like' },
      { name: 'author', label: 'Open profile' },
      { name: 'more', label: 'More options' },
    ]);
    await fireEvent(el, 'accessibilityAction', { nativeEvent: { actionName: 'more' } });
    await fireEvent.press(
      screen.getByRole('button', { name: "More options for Ada Broussard's post" }),
    );
    expect(onMore).toHaveBeenCalledTimes(2);
    const tree = view.toJSON();
    expect(smallTouchTargets(tree)).toEqual([]);
    expect(unlabeledControls(tree)).toEqual([]);
  });

  test('a Share button and action only when sharing is offered', async () => {
    await show();
    expect(screen.queryByTestId('feed-item-share')).toBeNull();
    expect(
      screen
        .getByTestId('feed-item')
        .props.accessibilityActions.some((a: { name: string }) => a.name === 'share'),
    ).toBe(false);

    const onShare = jest.fn();
    const { view } = await show({ onOpen: undefined, onShare });
    const el = screen.getByTestId('feed-item');
    expect(el.props.accessibilityActions).toContainEqual({ name: 'share', label: 'Share' });
    await fireEvent(el, 'accessibilityAction', { nativeEvent: { actionName: 'share' } });
    await fireEvent.press(screen.getByRole('button', { name: "Share Ada Broussard's post" }));
    expect(onShare).toHaveBeenCalledTimes(2);
    const tree = view.toJSON();
    expect(smallTouchTargets(tree)).toEqual([]);
    expect(unlabeledControls(tree)).toEqual([]);
  });

  test("a hidden profile's Share button does not name it", async () => {
    await show({ author: { kind: 'member', name: null, hidden: true }, onShare: jest.fn() });
    expect(screen.getByRole('button', { name: 'Share this post' })).toBeTruthy();
  });

  test('another kind of reaction leaves the heart as Like', async () => {
    await show({ post: { ...post, myReaction: 'love' } });
    expect(screen.getByTestId('feed-item-like').props.accessibilityState).toEqual({
      checked: false,
    });
    expect(screen.getByTestId('feed-item').props.accessibilityActions[1]).toEqual({
      name: 'like',
      label: 'Like',
    });
  });

  test('the heart and the label count likes only, not other kinds', async () => {
    await show({ post: { ...post, reactions: { love: 4 } } });
    expect(screen.getByTestId('feed-item-likes')).toHaveTextContent('0');
    expect(screen.getByTestId('feed-item').props.accessibilityLabel).toContain('Likes: 0.');
  });

  test('the label names the subject, photos and link host', async () => {
    await show({
      author: { kind: 'page', name: 'Parish News', hidden: false },
      post: {
        ...post,
        text: null,
        contentLanguage: 'en',
        photoMediaIds: ['m1', 'm2'],
        linkUrl: 'https://www.example.org/zydeco',
        subject: { type: 'event', id: 's1', preview: { title: 'Festival' } },
      },
    });
    expect(screen.getByTestId('feed-item').props.accessibilityLabel).toBe(
      'Parish News, 5 min ago, in English. Event. Festival Photos: 2. Link to www.example.org. Likes: 2. Comments: 4.',
    );
  });

  test('the inner author and heart buttons are named and hidden from assistive tech', async () => {
    await show();
    const author = screen.getByTestId('feed-item-author');
    const heart = screen.getByTestId('feed-item-like');
    expect(author.props.accessibilityLabel).toBe("Open Ada Broussard's profile");
    expect(heart.props.accessibilityLabel).toBe("Like Ada Broussard's post");
    for (const el of [author, heart]) {
      expect(el.props.accessibilityElementsHidden).toBe(true);
      expect(el.props.importantForAccessibility).toBe('no-hide-descendants');
    }
  });

  // The web has no screen-reader actions (react-native-web drops them), so
  // there the buttons stay reachable instead of hidden.
  test('on the web the author, More, heart, Share and link buttons stay reachable', async () => {
    const os = jest.replaceProperty(Platform, 'OS', 'web');
    try {
      const linked = { ...post, linkUrl: 'https://www.example.org/' };
      await show({ post: linked, onMore: jest.fn(), onShare: jest.fn() });
      for (const id of [
        'feed-item-author',
        'feed-item-more',
        'feed-item-like',
        'feed-item-share',
        'feed-item-link',
      ]) {
        const el = screen.getByTestId(id);
        expect(el.props['aria-hidden']).toBeUndefined();
        expect(el.props.accessibilityElementsHidden).toBeUndefined();
      }
      const heart = screen.getByTestId('feed-item-like');
      expect(heart.props).toMatchObject({ accessibilityRole: 'button', 'aria-pressed': false });
    } finally {
      os.restore();
    }
  });

  test('the name and time are never cut to one line', async () => {
    const { view } = await show();
    expect(JSON.stringify(view.toJSON())).not.toMatch(/numberOfLines/);
  });

  test('the link preview sits inside the card without a shadow, on sand', async () => {
    await show({ post: { ...post, linkUrl: 'https://www.example.org/' } });
    const card = screen.getByTestId('link-preview');
    expect(card.props.className).toMatch(/bg-muted/);
    expect(JSON.stringify(card.props.style ?? null)).not.toMatch(/boxShadow/);
  });

  test('a long text is cut for the label without splitting an emoji', async () => {
    await show({ post: { ...post, text: `${'a'.repeat(139)}😀 and more` } });
    const label: string = screen.getByTestId('feed-item').props.accessibilityLabel;
    expect(label).toContain(`${'a'.repeat(139)}😀 Likes: 2.`);
  });

  test('catalog text shows the unchecked marker in French; data stays as is', async () => {
    setUiLanguage('fr');
    try {
      await show({
        author: { kind: 'member', name: null, hidden: true },
        post: { ...post, editedAt: '2026-12-10T11:58:00Z' },
      });
      // Unavailable, the time, Edited and the language name each carry the marker.
      expect(screen.getAllByTestId('term-marker').length).toBeGreaterThanOrEqual(4);
      expect(screen.getByTestId('feed-item').props.accessibilityLabel).toMatch(
        /No checked term yet, shown in English\.$/,
      );
    } finally {
      await act(() => setUiLanguage('en'));
    }
  });
});

describe('ageText', () => {
  test('adds the year for a post from a past year', () => {
    expect(ageText('2025-11-30T18:00:00Z', NOW)).toBe('November 30, 2025');
    expect(ageText('2026-11-30T18:00:00Z', NOW)).toBe('November 30');
  });
});

describe('withLikeToggled', () => {
  test('adds a like, clears my like, and swaps another kind for a like', () => {
    const liked = withLikeToggled(post);
    expect(liked).toMatchObject({ myReaction: 'like', reactions: { like: 3, love: 1 } });
    expect(withLikeToggled(liked)).toMatchObject({
      myReaction: null,
      reactions: { like: 2, love: 1 },
    });
    // The heart only toggles like: another kind is replaced by like.
    expect(withLikeToggled({ ...post, myReaction: 'love' })).toMatchObject({
      myReaction: 'like',
      reactions: { like: 3, love: 0 },
    });
  });
});
