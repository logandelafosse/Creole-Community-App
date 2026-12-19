import { render, screen, fireEvent } from '@testing-library/react-native';
import { Platform } from 'react-native';

import {
  clippingRisks,
  smallTouchTargets,
  unlabeledControls,
} from '../../../../../tools/jest/a11y-helpers';
import type { Comment } from '../../index';
import { CommentItem, type CommentItemProps } from '../../native';

const NOW = new Date('2026-12-10T12:00:00Z');

const comment: Comment = {
  id: 'c1',
  authorActorId: 'a2',
  text: 'See you there.',
  state: 'published',
  createdAt: '2026-12-10T10:00:00Z',
  mine: false,
  reactions: { like: 3, love: 1 },
  myReaction: null,
  author: {
    actorId: 'a2',
    kind: 'member',
    name: 'Rosa Fontenot',
    avatarMediaId: null,
    hidden: false,
  },
};

async function show(over: Partial<CommentItemProps> = {}) {
  const props: CommentItemProps = {
    comment,
    now: NOW,
    onToggleLike: jest.fn(),
    onMore: jest.fn(),
    onOpenAuthor: jest.fn(),
    ...over,
  };
  return { props, view: await render(<CommentItem {...props} />) };
}

describe('CommentItem', () => {
  test('shows the author, the time, the text and the likes', async () => {
    await show();
    expect(screen.getByText('Rosa Fontenot')).toBeTruthy();
    expect(screen.getByText('2 h ago')).toBeTruthy();
    expect(screen.getByText('See you there.')).toBeTruthy();
    expect(screen.getByTestId('comment-item-likes')).toHaveTextContent('3');
  });

  test('the heart, More and the author call back, each with its own name', async () => {
    const { props } = await show();
    const heart = screen.getByRole('togglebutton', {
      name: "Like Rosa Fontenot's comment. Likes: 3",
    });
    expect(heart.props.accessibilityState).toEqual({ checked: false });
    await fireEvent.press(heart);
    await fireEvent.press(
      screen.getByRole('button', { name: "More options for Rosa Fontenot's comment" }),
    );
    await fireEvent.press(screen.getByRole('button', { name: "Open Rosa Fontenot's profile" }));
    expect(props.onToggleLike).toHaveBeenCalled();
    expect(props.onMore).toHaveBeenCalled();
    expect(props.onOpenAuthor).toHaveBeenCalled();
  });

  test('my like shows Remove like; my held comment shows the held note', async () => {
    await show({ comment: { ...comment, mine: true, state: 'held', myReaction: 'like' } });
    expect(
      screen.getByRole('togglebutton', {
        name: "Remove like from Rosa Fontenot's comment. Likes: 3",
      }).props.accessibilityState,
    ).toEqual({ checked: true });
    expect(screen.getByText(/Only you can see this for now/)).toBeTruthy();
  });

  // `togglebutton` isn't a web role, so on the web Like is a button with
  // aria-pressed (toggleA11y in the kit), liked or not.
  test('on the web the heart is a button with aria-pressed', async () => {
    const os = jest.replaceProperty(Platform, 'OS', 'web');
    try {
      const { props } = await show();
      const heart = screen.getByTestId('comment-item-like');
      expect(heart.props).toMatchObject({ accessibilityRole: 'button', 'aria-pressed': false });
      // No checked state from a togglebutton (the web reads aria-pressed only).
      expect(heart.props.accessibilityState?.checked).toBeUndefined();
      await fireEvent.press(heart);
      expect(props.onToggleLike).toHaveBeenCalled();
      await show({ comment: { ...comment, myReaction: 'like' } });
      expect(screen.getByTestId('comment-item-like').props).toMatchObject({
        accessibilityRole: 'button',
        'aria-pressed': true,
      });
    } finally {
      os.restore();
    }
  });

  test('a hidden profile shows a neutral name and no author button; no menu, no More', async () => {
    await show({
      comment: { ...comment, author: { ...comment.author, name: null, hidden: true } },
      onMore: undefined,
    });
    expect(screen.queryByTestId('comment-item-more')).toBeNull();
    expect(screen.getByText('Unavailable')).toBeTruthy();
    expect(screen.queryByTestId('comment-item-author')).toBeNull();
    expect(screen.getByTestId('comment-item-avatar-hidden')).toBeTruthy();
  });

  test("a hidden profile's heart and More do not name it", async () => {
    await show({
      comment: { ...comment, author: { ...comment.author, name: null, hidden: true } },
    });
    expect(screen.getByRole('togglebutton', { name: 'Like this comment. Likes: 3' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'More options for this comment' })).toBeTruthy();
  });

  test('a member who set no name shows No name, initials and the profile link', async () => {
    const { props } = await show({
      comment: { ...comment, myReaction: 'like', author: { ...comment.author, name: null } },
    });
    expect(screen.getByText('No name')).toBeTruthy();
    expect(screen.queryByText('Unavailable')).toBeNull();
    expect(screen.queryByTestId('comment-item-avatar-hidden')).toBeNull();
    expect(screen.getByRole('image', { name: 'No name' })).toBeTruthy();
    expect(
      screen.getByRole('togglebutton', { name: 'Remove like from this comment. Likes: 3' }),
    ).toBeTruthy();
    expect(screen.getByRole('button', { name: 'More options for this comment' })).toBeTruthy();
    await fireEvent.press(screen.getByRole('button', { name: 'Open profile' }));
    expect(props.onOpenAuthor).toHaveBeenCalled();
  });

  test('controls are labelled and large enough; text is never cut to a line count', async () => {
    const { view } = await show();
    const tree = view.toJSON();
    expect(unlabeledControls(tree)).toEqual([]);
    expect(smallTouchTargets(tree)).toEqual([]);
    // The icons' own glyphs don't scale; every text does.
    expect(clippingRisks(tree).filter((r) => r !== 'font scaling turned off')).toEqual([]);
  });
});
