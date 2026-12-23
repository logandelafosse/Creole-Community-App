// FB13 (US-FB-15): every feedback screen in light and dark. Each is checked as
// the rest of the app is (a role and a name on every control, 44 points, text
// that can grow), and its colours come from the theme it is drawn in: each
// token class has its dark twin, and each icon is drawn in that theme's
// token. The token pairs themselves are measured in packages/ui's contrast test.
import { color } from '@kv/ui';
import { PortalHost } from '@kv/ui/native';
import { fireEvent, render, screen } from '@testing-library/react-native';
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
import { err } from '@kv/kernel';
import { fakeClient, idMaker, memberEnv, memoryStorage, visitorEnv } from '../../__tests__/fakes';

let mockScheme: 'light' | 'dark' = 'light';
jest.mock('react-native/Libraries/Utilities/useColorScheme', () => ({
  __esModule: true,
  default: () => mockScheme,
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

beforeEach(() => {
  jest.spyOn(Image, 'getSize').mockImplementation(() => undefined);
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

const review = (env = memberEnv, answer?: ReturnType<typeof err>) => (
  <ReviewFeedback
    client={fakeClient(answer).client}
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

const screens: Record<string, () => ReactElement> = {
  Choose: () => <ChooseFeedback onChoose={noop} onBack={noop} />,
  'Choose at the daily limit': () => <ChooseFeedback onChoose={noop} onBack={noop} limit={5} />,
  'Write a problem': () => (
    <FeedbackForm
      kind="problem"
      initial={null}
      maxTextChars={2000}
      onCheck={noop}
      onKeep={noop}
      onDiscard={noop}
    />
  ),
  'Write an idea': () => (
    <FeedbackForm
      kind="idea"
      initial={idea()}
      maxTextChars={2000}
      onCheck={noop}
      onKeep={noop}
      onDiscard={noop}
    />
  ),
  'Check your screenshot': () => (
    <CheckScreenshot uri="file:///shot.jpg" onDone={noop} onRemove={noop} onEdited={noop} />
  ),
  'Review, a member': () => review(),
  'Review, a visitor': () => review(visitorEnv),
  'Review, offline': () => review(memberEnv, err('network')),
  "Review, didn't send": () => review(memberEnv, err('unknown')),
  'Review, daily limit': () => review(memberEnv, err('rate_limited')),
  'Review, signed out while sending': () => review(memberEnv, err('unauthenticated')),
  'Review, offline as a visitor': () => review(visitorEnv, err('network')),
  'Sent, a member': () => (
    <FeedbackSent reference="7KQ-4M2" signedIn onDone={noop} onHistory={noop} />
  ),
  'Sent, a visitor': () => <FeedbackSent reference="7KQ-4M2" signedIn={false} onDone={noop} />,
  'Your feedback': () => (
    <FeedbackHistory
      items={[waiting, sentItem]}
      onSendNow={noop}
      onEdit={noop}
      onDelete={noop}
      onNew={noop}
      onBack={noop}
    />
  ),
  'Your feedback, empty': () => (
    <FeedbackHistory
      items={[]}
      onSendNow={noop}
      onEdit={noop}
      onDelete={noop}
      onNew={noop}
      onBack={noop}
    />
  ),
  'Settings rows': () => <FeedbackSettingsRows waiting={1} onSend={noop} onHistory={noop} />,
  'Settings rows, off': () => (
    <FeedbackSettingsRows waiting={0} off onSend={noop} onHistory={noop} />
  ),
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
    const view = await render(
      <>
        {screens[name]!()}
        <PortalHost />
      </>,
    );
    // The states after a send show once Send to the team was pressed.
    if (name.startsWith('Review, ') && !name.endsWith('member') && !name.endsWith('visitor')) {
      await fireEvent.press(screen.getByRole('button', { name: 'Send to the team' }));
      await screen.findByRole('alert');
    }
    const tree = view.toJSON() as JsonElement | JsonElement[] | null;
    expectAccessible(tree as never);
    const classes = untwinned(tree);
    expect(classes.seen).toBeGreaterThan(0);
    expect(classes.missing).toEqual([]);
    expect(iconColors(tree).filter((c) => !theme.includes(c.toUpperCase()))).toEqual([]);
  });
});
