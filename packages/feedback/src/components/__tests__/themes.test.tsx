// FB13 (US-FB-15): every feedback screen in light and dark. Each is checked as
// the rest of the app is (a role and a name on every control, 44 points, text
// that can grow), and its colours come from the theme it is drawn in: each
// token class has its dark twin, and each icon is drawn in that theme's
// token. The token pairs themselves are measured in packages/ui's contrast test.
import { color } from '@kv/ui';
import { PortalHost } from '@kv/ui/native';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { Image, StyleSheet } from 'react-native';
import type { ReactElement } from 'react';
import type { JsonElement } from 'test-renderer';

import { expectAccessible, hostElements } from '../../../../../tools/jest/a11y-helpers';
import { createFeedbackStore, feedbackOwner, newFeedback, type FeedbackItem } from '../../index';
import {
  CheckScreenshot,
  ChooseFeedback,
  FeedbackForm,
  FeedbackHistory,
  FeedbackSent,
  FeedbackSettingsRows,
  ReviewFeedback,
} from '../../native';
import { err, ok } from '@kv/kernel';
import {
  fakeClient,
  idMaker,
  MEMBER_CODE,
  memberEnv,
  memoryStorage,
  visitorEnv,
} from '../../__tests__/fakes';

let mockScheme: 'light' | 'dark' = 'light';
jest.mock('nativewind', () => ({
  ...jest.requireActual('nativewind'),
  useColorScheme: () => ({ colorScheme: mockScheme }),
}));
jest.mock('react-native-view-shot', () => ({ captureRef: jest.fn() }));
jest.mock('@kv/media/native', () => ({ cropPhoto: jest.fn(), uploadFromDevice: jest.fn() }));

/** A token name, as color() from the kit knows it. */
const isToken = (name: string) => {
  try {
    color(name);
    return true;
  } catch {
    return false;
  }
};
/** The tokens feedback draws its icons in (a new icon token is added here). */
const ICON_TOKENS = [
  'foreground',
  'muted-foreground',
  'info-ink',
  'success',
  'destructive',
  'selected-foreground',
];

/** Image.getSize's callbacks; a case calls them to show the picture at its size. */
let sizes: ((width: number, height: number) => void)[] = [];
beforeEach(() => {
  sizes = [];
  jest.spyOn(Image, 'getSize').mockImplementation(((_uri: string, done) => {
    sizes.push(done);
  }) as typeof Image.getSize);
});

const noop = () => undefined;
const problem = () =>
  newFeedback(
    { kind: 'problem', text: 'The Messages tab stays blank', area: 'messages' },
    idMaker(),
  );
const idea = () =>
  newFeedback({ kind: 'idea', text: 'A dark map', detail: 'Find events' }, idMaker());
const sentItem: FeedbackItem = {
  id: 's1',
  kind: 'problem',
  area: 'home',
  crash: false,
  savedAt: '2026-12-20T15:00:00.000Z',
  savedWhy: 'later',
  state: 'sent',
  sentAt: '2026-12-20T15:00:00.000Z',
  reference: '7KQ-4M2',
};
const waiting: FeedbackItem = { ...problem(), savedWhy: 'offline' };

const review = (
  env = memberEnv,
  answer?: ReturnType<typeof err>,
  reads?: Parameters<typeof fakeClient>[1],
) => (
  <ReviewFeedback
    client={fakeClient(answer, reads).client}
    store={createFeedbackStore(memoryStorage())}
    item={problem()}
    env={env}
    owner={feedbackOwner(env.signedIn ? 'a1' : null)}
    makeId={idMaker()}
    onEdit={noop}
    onBack={noop}
    onSent={noop}
    onDone={noop}
    onHistory={noop}
    onSignIn={noop}
  />
);

type Case = {
  render: () => ReactElement;
  /** What is pressed after the screen shows, to reach the state checked. */
  then?: () => Promise<void>;
  /** The screen draws no icon (the rest must draw at least one, so the icon check bites). */
  noIcons?: true;
};

/** Review after Send to the team got `code`: the alert that state shows, by its heading. */
const reviewState = (env: typeof memberEnv, code: string, heading: string | RegExp): Case => ({
  render: () => review(env, err(code)),
  then: async () => {
    await fireEvent.press(screen.getByRole('button', { name: 'Send to the team' }));
    const alert = await screen.findByRole('alert');
    expect(String(alert.props.accessibilityLabel)).toMatch(heading);
  },
});

/** The screenshot once its size is known, with Cover a part or Crop pressed. */
const editing = (tool: RegExp, hint: string): Case => ({
  render: () => (
    <CheckScreenshot uri="file:///shot.jpg" onDone={noop} onRemove={noop} onEdited={noop} />
  ),
  then: async () => {
    await act(async () => sizes.forEach((done) => done(1080, 2400)));
    await fireEvent.press(screen.getByRole('button', { name: tool }));
    expect(screen.getByText(hint)).toBeTruthy();
  },
});

const screens: Record<string, Case> = {
  Choose: { render: () => <ChooseFeedback onChoose={noop} onBack={noop} /> },
  'Choose at the daily limit': {
    render: () => <ChooseFeedback onChoose={noop} onBack={noop} limit={5} />,
  },
  'Write a problem': {
    render: () => (
      <FeedbackForm
        kind="problem"
        initial={null}
        maxTextChars={2000}
        onCheck={noop}
        onKeep={noop}
        onDiscard={noop}
      />
    ),
  },
  'Write an idea': {
    // No area to pick, so no chevron.
    noIcons: true,
    render: () => (
      <FeedbackForm
        kind="idea"
        initial={idea()}
        maxTextChars={2000}
        onCheck={noop}
        onKeep={noop}
        onDiscard={noop}
      />
    ),
  },
  'Check your screenshot': {
    render: () => (
      <CheckScreenshot uri="file:///shot.jpg" onDone={noop} onRemove={noop} onEdited={noop} />
    ),
  },
  'Check your screenshot, Cover a part': editing(
    /^Cover a part/,
    'Drag across each part to cover it.',
  ),
  'Check your screenshot, Crop': editing(/^Crop/, 'Drag across the part to keep.'),
  'Review, a member': {
    render: () => review(),
    then: async () => {
      expect(await screen.findByText(MEMBER_CODE)).toBeTruthy();
    },
  },
  'Review, a member, member code not read': {
    render: () => review(memberEnv, undefined, { feedback_member_code: err('network') }),
    then: async () => {
      expect(await screen.findByText('Added when you send')).toBeTruthy();
    },
  },
  'Review, a member, member codes off': {
    render: () => review(memberEnv, undefined, { feedback_member_code: ok(null) }),
    then: async () => {
      await act(async () => undefined);
      expect(screen.queryByText('Member code')).toBeNull();
    },
  },
  'Review, a visitor': { render: () => review(visitorEnv) },
  'Review, offline': reviewState(memberEnv, 'network', /^You're offline\. Your feedback is saved/),
  "Review, didn't send": reviewState(memberEnv, 'unknown', /^It didn't go through/),
  'Review, daily limit': reviewState(memberEnv, 'rate_limited', /^You've (reached|sent)/),
  'Review, signed out while sending': reviewState(
    memberEnv,
    'unauthenticated',
    /^Please sign in again/,
  ),
  'Review, refused': reviewState(memberEnv, 'invalid', /^This feedback can't be sent/),
  'Review, turned off': reviewState(
    memberEnv,
    'feedback_off',
    /^The team isn't taking feedback right now/,
  ),
  'Review, offline as a visitor': reviewState(
    visitorEnv,
    'network',
    /^You're offline\. Nothing was sent/,
  ),
  'Sent, a member': {
    render: () => <FeedbackSent reference="7KQ-4M2" signedIn onDone={noop} onHistory={noop} />,
  },
  'Sent, a visitor': {
    render: () => <FeedbackSent reference="7KQ-4M2" signedIn={false} onDone={noop} />,
  },
  'Your feedback': {
    render: () => (
      <FeedbackHistory
        items={[waiting, sentItem]}
        onSendNow={noop}
        onEdit={noop}
        onDelete={noop}
        onNew={noop}
        onBack={noop}
      />
    ),
  },
  'Your feedback, empty': {
    render: () => (
      <FeedbackHistory
        items={[]}
        onSendNow={noop}
        onEdit={noop}
        onDelete={noop}
        onNew={noop}
        onBack={noop}
      />
    ),
  },
  'Settings rows': {
    render: () => <FeedbackSettingsRows waiting={1} onSend={noop} onHistory={noop} />,
  },
  'Settings rows, off': {
    render: () => <FeedbackSettingsRows waiting={0} off onSend={noop} onHistory={noop} />,
  },
};

/** Token classes (bg-, text-, border-) drawn, and those with no dark twin in the same element. */
function untwinned(tree: JsonElement | JsonElement[] | null) {
  const missing: string[] = [];
  let seen = 0;
  for (const el of hostElements(tree)) {
    const cls = String((el.props as { className?: unknown }).className ?? '').split(/\s+/);
    for (const c of cls) {
      const m = /^(bg|text|border)-(.+)$/.exec(c);
      if (!m || !isToken(m[2]!)) continue;
      seen += 1;
      if (!cls.includes(`dark:${m[1]}-${m[2]}-dark`)) missing.push(c);
    }
  }
  return { seen, missing };
}

/** The colour of every icon glyph, as drawn. */
function iconColors(tree: JsonElement | JsonElement[] | null): string[] {
  return hostElements(tree).flatMap((el) => {
    const style = StyleSheet.flatten((el.props as { style?: never }).style) as
      { fontFamily?: string; color?: string } | undefined;
    return el.type === 'Text' && /^ionicons/i.test(style?.fontFamily ?? '')
      ? [String(style?.color)]
      : [];
  });
}

describe.each(['light', 'dark'] as const)('feedback screens in %s', (scheme) => {
  const theme = ICON_TOKENS.map((t) => color(t, scheme).toUpperCase());

  test.each(Object.keys(screens))('%s', async (name) => {
    mockScheme = scheme;
    const { render: draw, then, noIcons } = screens[name]!;
    const view = await render(
      <>
        {draw()}
        <PortalHost />
      </>,
    );
    await then?.();
    const tree = view.toJSON() as JsonElement | JsonElement[] | null;
    expectAccessible(tree as never);
    const classes = untwinned(tree);
    expect(classes.seen).toBeGreaterThan(0);
    expect(classes.missing).toEqual([]);
    const icons = iconColors(tree);
    if (noIcons) expect(icons).toEqual([]);
    else expect(icons.length).toBeGreaterThan(0);
    expect(icons.filter((c) => !theme.includes(c.toUpperCase()))).toEqual([]);
  });
});
