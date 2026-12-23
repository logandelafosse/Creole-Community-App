import path from 'node:path';

import { err, ok, type Client, type Result } from '@kv/kernel';
import { t } from '@kv/localization';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react-native';
import { AccessibilityInfo, TextInput } from 'react-native';
import type { JsonElement, JsonNode } from 'test-renderer';

import { expectAccessible, hostElements } from '../../../../../tools/jest/a11y-helpers';
import { exposedIcons } from './icons';
import { deferred } from '../../../../../tools/jest/deferred';
import {
  createFeedbackStore,
  feedbackOwner,
  feedbackRequest,
  newFeedback,
  type FeedbackEnv,
  type FeedbackOwner,
  type Kind,
  type UiLanguage,
  type WaitingItem,
} from '../../index';
import { ReviewFeedback } from '../../native';
import {
  fakeClient,
  idMaker,
  memberEnv,
  memoryStorage,
  visitorEnv,
  watchGate,
} from '../../__tests__/fakes';

afterEach(() => jest.restoreAllMocks());

const problem = () =>
  newFeedback(
    { kind: 'problem', text: 'The Messages tab stays blank', area: 'messages' },
    idMaker(),
  );

function show(
  opts: {
    item?: WaitingItem;
    env?: FeedbackEnv;
    owner?: FeedbackOwner;
    client?: Client;
  } = {},
) {
  const storage = memoryStorage();
  const store = createFeedbackStore(storage);
  const fake = fakeClient();
  const props = {
    client: opts.client ?? fake.client,
    store,
    item: opts.item ?? problem(),
    env: opts.env ?? memberEnv,
    owner: opts.owner ?? feedbackOwner('a1'),
    makeId: idMaker(),
    onEdit: jest.fn(),
    onBack: jest.fn(),
    onSent: jest.fn(),
    onDone: jest.fn(),
    onHistory: jest.fn(),
    onSignIn: jest.fn(),
    onChange: jest.fn(),
  };
  const view = render(<ReviewFeedback {...props} />);
  return { view, props, store, storage, invoke: fake.invoke };
}

const sendButton = () => screen.getByRole('button', { name: 'Send to the team' });

describe('ReviewFeedback, what is shown', () => {
  test('a member sees the feedback and everything the app adds, with the email switch off', async () => {
    const { view } = show();
    await view;
    expect(screen.getByRole('header', { name: 'Check before you send' })).toBeTruthy();
    expect(screen.getByText("Something isn't working")).toBeTruthy();
    expect(screen.getByText('Messages')).toBeTruthy();
    expect(screen.getByText('The Messages tab stays blank')).toBeTruthy();
    expect(screen.getByText('1.0.0 (build 42), prod')).toBeTruthy();
    expect(screen.getByText('Phone')).toBeTruthy();
    expect(screen.getByText('Pixel 8, Android 15')).toBeTruthy();
    expect(screen.getByText('App language')).toBeTruthy();
    expect(screen.getByText('English')).toBeTruthy();
    expect(screen.getByText('M-7F3A9')).toBeTruthy();
    expect(
      screen.getByText(
        "The code lets the team look into the problem. Your name, posts and messages aren't included.",
      ),
    ).toBeTruthy();
    expect(
      screen.getByRole('switch', { name: 'Let the team email me' }).props.accessibilityState,
    ).toMatchObject({ checked: false });
    expect(
      screen.getByText('Only the app team sees it. Automated tools help sort it.'),
    ).toBeTruthy();
    expectAccessible((await view).toJSON() as never);
  });

  const CODE_NOTE =
    "The code lets the team look into the problem. Your name, posts and messages aren't included.";

  test("a member's problem shows the code the server read for them", async () => {
    const fake = fakeClient(undefined, { feedback_member_code: ok('M-9QRT2') });
    const { view } = show({ client: fake.client, env: { ...memberEnv, memberCode: null } });
    await view;
    await act(async () => undefined);
    expect(screen.getByText('Member code')).toBeTruthy();
    expect(screen.getByText('M-9QRT2')).toBeTruthy();
    expect(screen.getByText(CODE_NOTE)).toBeTruthy();
    expect(fake.rpc).toHaveBeenCalledWith('feedback_member_code', {});
  });

  test('while the code is read, the row says it is added when sent', async () => {
    const late = deferred<Result<unknown>>();
    const fake = fakeClient(undefined, { feedback_member_code: late.promise });
    const { view } = show({ client: fake.client });
    await view;
    expect(screen.getByText('Member code')).toBeTruthy();
    expect(screen.getByText('Added when you send')).toBeTruthy();
    expect(screen.getByText(CODE_NOTE)).toBeTruthy();
    await act(() => late.resolve(ok('M-9QRT2')));
    expect(screen.getByText('M-9QRT2')).toBeTruthy();
    expect(screen.queryByText('Added when you send')).toBeNull();
  });

  test('when the read fails, the row still says it is added when sent', async () => {
    const fake = fakeClient(undefined, { feedback_member_code: err('network') });
    const { view } = show({ client: fake.client });
    await view;
    await act(async () => undefined);
    expect(screen.getByText('Member code')).toBeTruthy();
    expect(screen.getByText('Added when you send')).toBeTruthy();
    expect(screen.getByText(CODE_NOTE)).toBeTruthy();
  });

  test('with member codes off, there is no code row and no note', async () => {
    const off = fakeClient(undefined, { feedback_member_code: ok(null) });
    const { view } = show({ client: off.client });
    await view;
    await act(async () => undefined);
    expect(screen.queryByText('Member code')).toBeNull();
    expect(screen.queryByText(CODE_NOTE)).toBeNull();
    expect(screen.getByText('App language')).toBeTruthy();
  });

  test('the setting off hides the row even when the code read fails', async () => {
    const settings = {
      enabled: true,
      visitor_enabled: true,
      attach_member_code: false,
      screenshots_enabled: true,
      max_text_chars: 2000,
      max_screenshots: 3,
      crash_exception: true,
    };
    const fake = fakeClient(undefined, {
      feedback_member_code: err('network'),
      feedback_settings: ok([settings]),
    });
    const { view } = show({ client: fake.client });
    await view;
    await act(async () => undefined);
    expect(screen.queryByText('Member code')).toBeNull();
    expect(screen.queryByText('Added when you send')).toBeNull();
    expect(screen.queryByText(CODE_NOTE)).toBeNull();
  });

  test('a failed code read is read again on Send and on Try again', async () => {
    const fake = fakeClient(err('timeout'));
    const codes: Result<unknown>[] = [err('network'), err('network'), ok('M-9QRT2')];
    fake.rpc.mockImplementation(async (name: string) =>
      name === 'feedback_member_code' ? (codes.shift() ?? ok('M-9QRT2')) : ok([]),
    );
    const codeReads = () =>
      fake.rpc.mock.calls.filter(([name]) => name === 'feedback_member_code').length;
    const { view } = show({ client: fake.client });
    await view;
    await act(async () => undefined);
    expect(screen.getByText('Added when you send')).toBeTruthy();
    await fireEvent.press(sendButton());
    const tryAgain = () => screen.getByRole('button', { name: 'Try again' });
    await waitFor(() => expect(tryAgain()).toBeTruthy());
    expect(codeReads()).toBe(2);
    await fireEvent.press(tryAgain());
    await waitFor(() => expect(codeReads()).toBe(3));
    // Read now: the next Try again reads nothing more.
    await waitFor(() => expect(tryAgain()).toBeEnabled());
    await fireEvent.press(tryAgain());
    await waitFor(() => expect(fake.invoke).toHaveBeenCalledTimes(3));
    expect(codeReads()).toBe(3);
  });

  test('a code that was read is not read again on Send', async () => {
    const fake = fakeClient(err('timeout'));
    const { view } = show({ client: fake.client });
    await view;
    await act(async () => undefined);
    await fireEvent.press(sendButton());
    await screen.findByRole('button', { name: 'Try again' });
    expect(fake.rpc.mock.calls.filter(([name]) => name === 'feedback_member_code')).toHaveLength(1);
  });

  test('a code read that finishes after the screen closed changes nothing', async () => {
    const late = deferred<Result<unknown>>();
    const fake = fakeClient(undefined, { feedback_member_code: late.promise });
    const gate = watchGate('memberCode');
    const { view } = show({ client: fake.client });
    await (await view).unmount();
    await act(() => late.resolve(ok('M-9QRT2')));
    // The screen is gone and never renders again: the drop shows at the gate.
    expect(await Promise.all(gate.outcomes)).toEqual([false]);
    expect(gate.applied).not.toHaveBeenCalled();
  });

  test('a visitor reads no code', async () => {
    const fake = fakeClient();
    const { view } = show({ client: fake.client, env: visitorEnv, owner: feedbackOwner(null) });
    await view;
    await act(async () => undefined);
    expect(fake.rpc.mock.calls.map(([name]) => name)).not.toContain('feedback_member_code');
  });

  test('an idea reads no code: it carries the app version only', async () => {
    const fake = fakeClient();
    const item = newFeedback({ kind: 'idea', text: 'Bookmarks' }, idMaker());
    const { view } = show({ client: fake.client, item });
    await view;
    await act(async () => undefined);
    expect(fake.rpc.mock.calls.map(([name]) => name)).not.toContain('feedback_member_code');
    expect(screen.queryByText('Member code')).toBeNull();
  });

  test('a visitor sees the app version, the browser and the app language, and no email switch', async () => {
    const { view } = show({ env: visitorEnv, owner: feedbackOwner(null) });
    await view;
    expect(screen.getByText('App version')).toBeTruthy();
    expect(screen.getByText('Browser')).toBeTruthy();
    expect(screen.getByText('Firefox, Linux')).toBeTruthy();
    // The request carries the app language and the issue writes it for a visitor too.
    expect(screen.getByText('App language')).toBeTruthy();
    expect(screen.getByText('English')).toBeTruthy();
    // The issue's member-code line only says "signed out": nothing about them.
    expect(screen.queryByText('Member code')).toBeNull();
    expect(screen.queryByRole('switch')).toBeNull();
  });

  test("a visitor's Send is ready to press: nothing waits on the device id or settings", async () => {
    const { view, invoke } = show({ env: visitorEnv, owner: feedbackOwner(null) });
    await view;
    const send = sendButton();
    expect(send.props.accessibilityState).toMatchObject({ disabled: false });
    await fireEvent.press(send);
    await waitFor(() => expect(invoke).toHaveBeenCalledTimes(1));
  });

  test('the lock icon is hidden from screen readers', async () => {
    const { view } = show();
    expect(exposedIcons((await view).toJSON() as JsonElement)).toBe(0);
  });

  test('an idea lists the app version only', async () => {
    const item = newFeedback({ kind: 'idea', text: 'Bookmarks', detail: 'Read later' }, idMaker());
    const { view } = show({ item });
    await view;
    expect(screen.getByText('An idea')).toBeTruthy();
    expect(screen.getByText('Read later')).toBeTruthy();
    expect(screen.getByText('App version')).toBeTruthy();
    expect(screen.queryByText('Phone')).toBeNull();
    expect(screen.queryByText('App language')).toBeNull();
    expect(screen.queryByText('Member code')).toBeNull();
  });

  test('Edit goes back to the form', async () => {
    const { view, props } = show();
    await view;
    await fireEvent.press(screen.getByRole('button', { name: 'Edit' }));
    expect(props.onEdit).toHaveBeenCalledTimes(1);
  });
});

describe('ReviewFeedback, sending', () => {
  test('nothing is sent until the press; then it is saved, sent once and recorded', async () => {
    const { view, invoke, props, store } = show();
    await view;
    await act(async () => undefined);
    expect(invoke).not.toHaveBeenCalled();
    await fireEvent.press(screen.getByRole('switch', { name: 'Let the team email me' }));
    await fireEvent.press(sendButton());
    await act(async () => undefined);
    expect(invoke).toHaveBeenCalledTimes(1);
    expect(invoke.mock.calls[0]?.[1]).toMatchObject({ allow_email: true, kind: 'problem' });
    expect(props.onSent).toHaveBeenCalledWith('7KQ-4M2');
    expect(await store.list('a1')).toEqual([
      expect.objectContaining({ state: 'sent', reference: '7KQ-4M2' }),
    ]);
  });

  test('while sending: "Sending…", keep the app open, no second press, Edit off', async () => {
    const answer = deferred<Result<unknown>>();
    const { view, invoke, props } = show();
    invoke.mockReturnValueOnce(answer.promise as never);
    await view;
    await fireEvent.press(sendButton());
    const sending = screen.getByRole('button', { name: 'Sending…' });
    expect(sending.props.accessibilityState).toMatchObject({ disabled: true, busy: true });
    expect(screen.getByText('Keep the app open for a moment.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Edit' }).props.accessibilityState).toMatchObject({
      disabled: true,
    });
    await fireEvent.press(sending);
    await act(() => answer.resolve(ok({ reference: '7KQ-4M2' })));
    expect(invoke).toHaveBeenCalledTimes(1);
    expect(props.onSent).toHaveBeenCalledTimes(1);
  });

  test.each([['network'], ['rate_limited'], ['unauthenticated'], ['timeout'], ['feedback_off']])(
    'a send that ends with %s keeps the item waiting and never sends again by itself',
    async (code) => {
      const { view, invoke, props, store } = show();
      invoke.mockResolvedValueOnce(err(code) as never);
      await view;
      await fireEvent.press(sendButton());
      expect(await screen.findByRole('alert')).toBeTruthy();
      expect(props.onSent).not.toHaveBeenCalled();
      expect(await store.list('a1')).toEqual([
        expect.objectContaining({ state: 'waiting', text: 'The Messages tab stays blank' }),
      ]);
      await act(async () => undefined);
      expect(invoke).toHaveBeenCalledTimes(1);
      // The summary of what was written stays in view; the full review is gone.
      expect(screen.getByText('The Messages tab stays blank')).toBeTruthy();
      expect(screen.queryByRole('button', { name: 'Send to the team' })).toBeNull();
    },
  );
});

describe('ReviewFeedback, a send that finishes late', () => {
  test('after the screen closed: no navigation, no error, and the store still learns it', async () => {
    const answer = deferred<Result<unknown>>();
    const { view, invoke, props, store } = show();
    invoke.mockReturnValueOnce(answer.promise as never);
    const shown = await view;
    await fireEvent.press(sendButton());
    await shown.unmount();
    await act(() => answer.resolve(ok({ reference: '7KQ-4M2' })));
    expect(props.onSent).not.toHaveBeenCalled();
    expect(await store.list('a1')).toEqual([
      expect.objectContaining({ state: 'sent', reference: '7KQ-4M2' }),
    ]);
  });

  test('after another account signed in: nothing shows for the old account', async () => {
    const answer = deferred<Result<unknown>>();
    const { view, invoke, props } = show();
    invoke.mockReturnValueOnce(answer.promise as never);
    const shown = await view;
    await fireEvent.press(sendButton());
    await shown.rerender(<ReviewFeedback {...props} owner={feedbackOwner('a2')} />);
    await act(() => answer.resolve(err('network')));
    expect(props.onSent).not.toHaveBeenCalled();
    expect(screen.queryByRole('alert')).toBeNull();
  });
});

// The rows on screen against the send-feedback function's own issue: parse()
// and issueBody() in supabase/functions/send-feedback/handler.ts, run on the
// request sendFeedback sends for the same item.
type Caller = { kind: 'member'; accountId: string } | { kind: 'visitor' };
type Handler = {
  parse(body: unknown): { ok: true; value: unknown } | { ok: false; code: string };
  issueBody(input: unknown, admitted: Record<string, unknown>, caller: Caller): string;
};
// Loaded at run time (Babel strips its types); the type check does not reach Deno code.
// eslint-disable-next-line @typescript-eslint/no-require-imports
const handler = require(
  path.resolve(__dirname, '../../../../../supabase/functions/send-feedback/handler.ts'),
) as Handler;

/** The issue's "Added by the app" label for each label on screen. */
const ISSUE_LABEL: Record<string, string> = {
  'App version': 'App version',
  Phone: 'Phone',
  Browser: 'Phone',
  'App language': 'App language',
  'Member code': 'Member code',
};

function textOf(el: JsonElement): string {
  return (el.children ?? [])
    .map((c: JsonNode) => (typeof c === 'string' ? c : textOf(c)))
    .join('')
    .trim();
}

/** The "Added for you" rows the screen renders, as issue label to the value shown. */
function rowsOnScreen(tree: JsonElement): Map<string, string> {
  return new Map(
    hostElements(tree).flatMap((el): [string, string][] => {
      const kids = (el.children ?? []).filter(
        (c: JsonNode): c is JsonElement => typeof c !== 'string',
      );
      if (el.type !== 'View' || kids.length !== 2 || kids.some((k) => k.type !== 'Text')) return [];
      const label = ISSUE_LABEL[textOf(kids[0]!)];
      return label ? [[label, textOf(kids[1]!)]] : [];
    }),
  );
}

/** The function's "Added by the app" lines for the item, written the way the screen shows them. */
function issueAsShown(item: WaitingItem, env: FeedbackEnv): Map<string, string> {
  const parsed = handler.parse(feedbackRequest(item, env));
  if (!parsed.ok) throw new Error(`the function refused the body: ${parsed.code}`);
  const caller: Caller = env.signedIn ? { kind: 'member', accountId: 'a1' } : { kind: 'visitor' };
  const body = handler.issueBody(
    parsed.value,
    {
      submissionId: 's',
      reference: '7KQ-4M2',
      state: 'pending',
      firstTry: true,
      memberCode: item.kind === 'problem' && env.signedIn ? env.memberCode : null,
      createdAt: '2026-12-23T15:04:05Z',
    },
    caller,
  );
  const lines = body.slice(body.indexOf('### Added by the app')).split('\n');
  const wanted = new Set(Object.values(ISSUE_LABEL));
  return new Map(
    lines.flatMap((line): [string, string][] => {
      const m = /^- ([^:]+): (.*)$/.exec(line);
      const [label, raw] = [m?.[1], (m?.[2] ?? '').replace(/`+/g, '')];
      if (!label || !wanted.has(label)) return [];
      // A visitor's member-code line only says "signed out"; the screen leaves it out.
      if (label === 'Member code' && !env.signedIn) return [];
      return [[label, label === 'App language' ? t(`language.${raw as UiLanguage}`) : raw]];
    }),
  );
}

describe('ReviewFeedback lists every line the function adds to the issue', () => {
  test.each([
    ["a visitor's problem", 'problem', visitorEnv],
    ["a member's problem", 'problem', memberEnv],
    ["a member's idea", 'idea', memberEnv],
    ["a visitor's idea", 'idea', visitorEnv],
  ] as const)('%s', async (_who, kind: Kind, env) => {
    const item = newFeedback({ kind, text: 'Words', area: 'news' }, idMaker());
    const owner = feedbackOwner(env.signedIn ? 'a1' : null);
    const { view } = show({ item, env, owner });
    const shown = rowsOnScreen((await view).toJSON() as JsonElement);
    expect(shown.size).toBeGreaterThan(0);
    expect(shown).toEqual(issueAsShown(item, env));
  });
});

describe('ReviewFeedback, a send that did not go through', () => {
  test('focus moves to the alert each time, and "Keep the app open" is said while sending', async () => {
    const focus = jest.spyOn(AccessibilityInfo, 'sendAccessibilityEvent');
    const say = jest.spyOn(AccessibilityInfo, 'announceForAccessibility');
    // React Native's jest mock keeps calls from earlier tests.
    focus.mockClear();
    say.mockClear();
    const answer = deferred<Result<unknown>>();
    const { view, invoke } = show();
    invoke.mockReturnValueOnce(answer.promise as never);
    await view;
    await fireEvent.press(sendButton());
    expect(say).toHaveBeenCalledWith('Keep the app open for a moment.');
    expect(focus).not.toHaveBeenCalled();
    await act(() => answer.resolve(err('timeout')));
    const alert = await screen.findByRole('alert');
    expect(focus).toHaveBeenCalledTimes(1);
    expect(focus).toHaveBeenCalledWith(expect.anything(), 'focus');
    expect(alert).toHaveTextContent(/It didn't go through/);
    // A second failure moves focus there again.
    invoke.mockResolvedValueOnce(err('timeout') as never);
    await fireEvent.press(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(focus).toHaveBeenCalledTimes(2));
    focus.mockRestore();
    say.mockRestore();
  });

  test.each([
    ['admitted before', true],
    ['never admitted', false],
  ] as const)(
    'turning the email switch on for an item %s: a new key only if it was admitted',
    async (_case, admitted) => {
      const item = { ...problem(), admitted };
      const { view, invoke } = show({ item });
      await view;
      await fireEvent.press(screen.getByRole('switch', { name: 'Let the team email me' }));
      await fireEvent.press(sendButton());
      await waitFor(() => expect(invoke).toHaveBeenCalledTimes(1));
      expect(invoke.mock.calls[0]?.[1]).toMatchObject({ allow_email: true });
      expect(invoke.mock.calls[0]?.[1].idempotency_key !== item.key).toBe(admitted);
    },
  );

  test('the item a failed send leaves goes to onKept, admitted once the server may have it', async () => {
    const onKept = jest.fn();
    const storage = { store: createFeedbackStore(memoryStorage()) };
    const fake = fakeClient(err('network'));
    const item = problem();
    await render(
      <ReviewFeedback
        client={fake.client}
        store={storage.store}
        item={item}
        env={memberEnv}
        owner={feedbackOwner('a1')}
        makeId={idMaker()}
        onEdit={jest.fn()}
        onBack={jest.fn()}
        onSent={jest.fn()}
        onKept={onKept}
        onDone={jest.fn()}
        onHistory={jest.fn()}
        onSignIn={jest.fn()}
      />,
    );
    await fireEvent.press(sendButton());
    await waitFor(() => expect(onKept).toHaveBeenCalledTimes(1));
    expect(onKept.mock.calls[0]?.[0]).toMatchObject({ id: item.id, key: item.key, admitted: true });
  });
});

// US-FB-13: a visitor may leave an address for a reply. It is checked for
// shape only, sent only as reply_email, and kept with the item for Edit.
describe("ReviewFeedback, a visitor's email for a reply", () => {
  const asVisitor = (item?: WaitingItem, client?: Client) =>
    show({ env: visitorEnv, owner: feedbackOwner(null), item, client });
  const field = () => screen.getByLabelText('Email for a reply (optional)');

  test('a visitor gets the optional field and its note; a member does not', async () => {
    const { view } = asVisitor();
    await view;
    expect(field()).toBeTruthy();
    expect(field().props.keyboardType).toBe('email-address');
    expect(
      screen.getByText("Only used to answer this. You're not signed in, so no account is added."),
    ).toBeTruthy();
    expectAccessible((await view).toJSON() as never);
    await (await view).unmount();

    await show().view;
    expect(screen.queryByLabelText('Email for a reply (optional)')).toBeNull();
    expect(screen.queryByText(/no account is added/)).toBeNull();
  });

  test('left empty: sent with no reply address', async () => {
    const { view, invoke } = asVisitor();
    await view;
    await fireEvent.press(sendButton());
    await waitFor(() => expect(invoke).toHaveBeenCalledTimes(1));
    expect(invoke.mock.calls[0]?.[1]).toMatchObject({ reply_email: null, allow_email: false });
  });

  test('an address not in the shape of one: the alert at the field, focus there, nothing sent', async () => {
    const focus = jest.spyOn(TextInput.prototype, 'focus').mockImplementation(() => undefined);
    const { view, invoke } = asVisitor();
    await view;
    await fireEvent.changeText(field(), 'sam at example');
    await fireEvent.press(sendButton());
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(
      "This doesn't look like an email address. Check it, or leave it empty.",
    );
    expect(focus).toHaveBeenCalled();
    await act(async () => undefined);
    expect(invoke).not.toHaveBeenCalled();
    // Writing in the field clears its alert; a good address then goes, trimmed.
    await fireEvent.changeText(field(), ' sam@example.com ');
    expect(screen.queryByRole('alert')).toBeNull();
    await fireEvent.press(sendButton());
    await waitFor(() => expect(invoke).toHaveBeenCalledTimes(1));
    expect(invoke.mock.calls[0]?.[1]).toMatchObject({ reply_email: 'sam@example.com' });
    focus.mockRestore();
  });

  test('what is typed is handed on with the item, so Edit keeps it', async () => {
    const { view, props } = asVisitor();
    await view;
    await fireEvent.changeText(field(), 'sam@example.com');
    expect(props.onChange).toHaveBeenLastCalledWith(
      expect.objectContaining({ id: props.item.id, replyEmail: 'sam@example.com' }),
    );
    await fireEvent.changeText(field(), '  ');
    expect(props.onChange).toHaveBeenLastCalledWith(
      expect.objectContaining({ id: props.item.id, replyEmail: null }),
    );
  });

  test('an item coming back with an address shows it in the field', async () => {
    const item = { ...problem(), replyEmail: 'sam@example.com' };
    await asVisitor(item).view;
    expect(field().props.value).toBe('sam@example.com');
  });

  test.each([
    ['unchanged keeps its key', null, false],
    ['a new address makes a new key, as the email switch does', 'sam@example.com', true],
  ])('an item the server may already have: %s', async (_name, typed, renewed) => {
    const item = { ...problem(), admitted: true };
    const { view, invoke } = asVisitor(item);
    await view;
    if (typed) await fireEvent.changeText(field(), typed);
    await fireEvent.press(sendButton());
    await waitFor(() => expect(invoke).toHaveBeenCalledTimes(1));
    expect(invoke.mock.calls[0]?.[1].idempotency_key !== item.key).toBe(renewed);
    expect(invoke.mock.calls[0]?.[1]).toMatchObject({ reply_email: typed });
  });
});

describe('ReviewFeedback, screenshots', () => {
  const withShots = () =>
    newFeedback(
      {
        kind: 'problem',
        text: 'The Messages tab stays blank',
        screenshots: [{ uri: 'file:///a.jpg' }, { uri: 'file:///b.jpg' }],
      },
      idMaker(),
    );

  function showShots(upload: jest.Mock) {
    const store = createFeedbackStore(memoryStorage());
    const fake = fakeClient();
    const props = {
      client: fake.client,
      store,
      item: withShots(),
      env: memberEnv,
      owner: feedbackOwner('a1'),
      makeId: idMaker(),
      onEdit: jest.fn(),
      onBack: jest.fn(),
      onSent: jest.fn(),
      onKept: jest.fn(),
      onDone: jest.fn(),
      onHistory: jest.fn(),
      onSignIn: jest.fn(),
      upload,
    };
    const view = render(<ReviewFeedback {...props} />);
    return { view, props, store, invoke: fake.invoke };
  }

  test('shows each screenshot as a thumbnail with its number', async () => {
    const { view } = showShots(jest.fn());
    await view;
    expect(screen.getByRole('image', { name: 'Screenshot 1' })).toBeTruthy();
    expect(screen.getByRole('image', { name: 'Screenshot 2' })).toBeTruthy();
    expectAccessible((await view).toJSON() as never);
  });

  test('the press uploads each screenshot for feedback, then sends their ids', async () => {
    let n = 0;
    const upload = jest.fn(async () => ok(`media-${++n}`));
    const { view, props, invoke } = showShots(upload);
    await view;
    expect(upload).not.toHaveBeenCalled();
    await fireEvent.press(sendButton());
    await waitFor(() => expect(props.onSent).toHaveBeenCalledWith('7KQ-4M2'));
    expect(upload.mock.calls).toEqual([['file:///a.jpg'], ['file:///b.jpg']]);
    expect(invoke.mock.calls[0]?.[1]).toMatchObject({ screenshots: ['media-1', 'media-2'] });
  });

  test('a failed upload sends nothing, shows "It didn\'t go through" and keeps the ids it got', async () => {
    const upload = jest
      .fn()
      .mockResolvedValueOnce(ok('media-1'))
      .mockResolvedValueOnce(err('upload_failed'));
    const { view, props, invoke } = showShots(upload);
    await view;
    await fireEvent.press(sendButton());
    expect(await screen.findByText("It didn't go through")).toBeTruthy();
    expect(invoke).not.toHaveBeenCalled();
    expect(props.onKept).toHaveBeenCalledWith(
      expect.objectContaining({
        screenshots: [{ uri: 'file:///a.jpg', mediaId: 'media-1' }, { uri: 'file:///b.jpg' }],
      }),
    );
    // Try again uploads only what is left.
    upload.mockResolvedValueOnce(ok('media-2'));
    await fireEvent.press(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(props.onSent).toHaveBeenCalled());
    expect(upload).toHaveBeenLastCalledWith('file:///b.jpg');
    expect(upload).toHaveBeenCalledTimes(3);
  });

  test('a screenshot whose file has gone is taken out with a notice, before anything is sent', async () => {
    const upload = jest
      .fn()
      .mockResolvedValueOnce(err('unreadable_image'))
      .mockResolvedValueOnce(ok('media-1'));
    const { view, props, invoke } = showShots(upload);
    await view;
    await fireEvent.press(sendButton());
    expect(
      await screen.findByText(
        'A screenshot was no longer on this phone, so it was taken out. Check your feedback, then send it again.',
      ),
    ).toBeTruthy();
    expect(invoke).not.toHaveBeenCalled();
    expect(screen.queryByRole('image', { name: 'Screenshot 2' })).toBeNull();
    expect(screen.getByRole('image', { name: 'Screenshot 1' })).toBeTruthy();
    expect(props.onKept).toHaveBeenCalledWith(
      expect.objectContaining({ screenshots: [{ uri: 'file:///b.jpg', mediaId: 'media-1' }] }),
    );
    await fireEvent.press(sendButton());
    await waitFor(() => expect(invoke).toHaveBeenCalledTimes(1));
    expect(invoke.mock.calls[0]?.[1]).toMatchObject({ screenshots: ['media-1'] });
  });

  test('a second press while the screenshots upload uploads each once and sends once', async () => {
    const first = deferred<Result<string>>();
    let n = 0;
    const upload = jest
      .fn()
      .mockReturnValueOnce(first.promise)
      .mockImplementation(async () => ok(`media-${++n + 1}`));
    const { view, props, invoke } = showShots(upload);
    await view;
    await fireEvent.press(sendButton());
    await fireEvent.press(screen.getByRole('button', { name: 'Sending…' }));
    await act(() => first.resolve(ok('media-1')));
    await waitFor(() => expect(props.onSent).toHaveBeenCalledTimes(1));
    expect(upload.mock.calls).toEqual([['file:///a.jpg'], ['file:///b.jpg']]);
    expect(invoke).toHaveBeenCalledTimes(1);
    expect(invoke.mock.calls[0]?.[1]).toMatchObject({ screenshots: ['media-1', 'media-2'] });
  });

  test('uploads the server no longer has are uploaded again on the next press', async () => {
    let n = 0;
    const upload = jest.fn(async () => ok(`media-${++n}`));
    const { view, props, invoke } = showShots(upload);
    invoke.mockResolvedValueOnce(err('not_found') as never);
    await view;
    await fireEvent.press(sendButton());
    expect(await screen.findByText("It didn't go through")).toBeTruthy();
    expect(props.onKept).toHaveBeenLastCalledWith(
      expect.objectContaining({
        screenshots: [{ uri: 'file:///a.jpg' }, { uri: 'file:///b.jpg' }],
      }),
    );
    await fireEvent.press(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(props.onSent).toHaveBeenCalled());
    expect(upload).toHaveBeenCalledTimes(4);
    expect(invoke.mock.calls[1]?.[1]).toMatchObject({ screenshots: ['media-3', 'media-4'] });
  });

  test('screenshots the stored copy lost (a web reload) are named before the send', async () => {
    const store = createFeedbackStore(memoryStorage());
    const fake = fakeClient();
    const item = { ...withShots(), screenshots: [{ uri: 'file:///b.jpg' }], lostScreenshots: 1 };
    const onSent = jest.fn();
    const view = render(
      <ReviewFeedback
        client={fake.client}
        store={store}
        item={item}
        env={memberEnv}
        owner={feedbackOwner('a1')}
        makeId={idMaker()}
        onEdit={jest.fn()}
        onBack={jest.fn()}
        onSent={onSent}
        onDone={jest.fn()}
        onHistory={jest.fn()}
        onSignIn={jest.fn()}
        upload={jest.fn(async () => ok('media-1'))}
      />,
    );
    await view;
    expect(
      screen.getByText(
        'A screenshot was no longer on this phone, so it was taken out. Check your feedback, then send it again.',
      ),
    ).toBeTruthy();
    expect(fake.invoke).not.toHaveBeenCalled();
    await fireEvent.press(sendButton());
    await waitFor(() => expect(onSent).toHaveBeenCalled());
    expect(fake.invoke.mock.calls[0]?.[1]).toMatchObject({ screenshots: ['media-1'] });
  });

  test('an upload that ends after the screen closed changes nothing on screen', async () => {
    const later = deferred<Result<string>>();
    const upload = jest.fn(() => later.promise);
    const { view, props, invoke } = showShots(upload);
    await view;
    await fireEvent.press(sendButton());
    await (await view).unmount();
    await act(() => later.resolve(err('upload_failed')));
    expect(props.onKept).not.toHaveBeenCalled();
    expect(invoke).not.toHaveBeenCalled();
  });
});

// Each state a send can end in that is not Sent (US-FB-08 to US-FB-11), as
// the States and Checks artboards draw them.
describe('ReviewFeedback, the states after a send', () => {
  async function failWith(code: string, opts: Parameters<typeof show>[0] = {}) {
    const shown = show(opts);
    shown.invoke.mockResolvedValueOnce(err(code) as never);
    await shown.view;
    await fireEvent.press(sendButton());
    await screen.findByRole('alert');
    return shown;
  }
  /** The alert shows the heading and the line, inside the one alert. */
  const expectAlert = (title: string, body: string) => {
    const alert = screen.getByRole('alert');
    expect(within(alert).getByText(title)).toBeTruthy();
    expect(within(alert).getByText(body)).toBeTruthy();
  };
  const quotaRow = (used: number) =>
    ok([{ daily_limit: 5, used, crash_left: 2, resets_at: '2026-12-24T06:00:00Z' }]);

  test('offline: "You\'re offline", saved as offline; Okay and See your feedback', async () => {
    const { props, store, view, invoke } = await failWith('network');
    expectAlert(
      "You're offline",
      "Your feedback is saved under Your feedback in Settings. When you're back online, the app will ask before sending it.",
    );
    expect(await store.list('a1')).toEqual([
      expect.objectContaining({ state: 'waiting', savedWhy: 'offline' }),
    ]);
    expectAccessible((await view).toJSON() as never);
    await fireEvent.press(screen.getByRole('button', { name: 'See your feedback' }));
    expect(props.onHistory).toHaveBeenCalledTimes(1);
    await fireEvent.press(screen.getByRole('button', { name: 'Okay' }));
    expect(props.onDone).toHaveBeenCalledTimes(1);
    expect(invoke).toHaveBeenCalledTimes(1);
  });

  test('offline as a visitor: no history; Try again and Okay', async () => {
    const { props, invoke } = await failWith('network', {
      env: visitorEnv,
      owner: feedbackOwner(null),
    });
    expectAlert("You're offline", "Nothing was sent. Try again when you're back online.");
    expect(screen.queryByRole('button', { name: 'See your feedback' })).toBeNull();
    await fireEvent.press(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(props.onSent).toHaveBeenCalled());
    expect(invoke).toHaveBeenCalledTimes(2);
  });

  test("didn't send: Try again sends the same item with the same key", async () => {
    const { props, invoke, view } = await failWith('timeout');
    expectAlert(
      "It didn't go through",
      'Your feedback is still here, so nothing is lost. Try again in a moment.',
    );
    expectAccessible((await view).toJSON() as never);
    await fireEvent.press(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(props.onSent).toHaveBeenCalledWith('7KQ-4M2'));
    expect(invoke).toHaveBeenCalledTimes(2);
    expect(invoke.mock.calls[1]?.[1].idempotency_key).toBe(
      invoke.mock.calls[0]?.[1].idempotency_key,
    );
  });

  test("didn't send: while trying again the press shows Sending… and can't be pressed twice", async () => {
    const { invoke } = await failWith('timeout');
    const answer = deferred<Result<unknown>>();
    invoke.mockReturnValueOnce(answer.promise as never);
    await fireEvent.press(screen.getByRole('button', { name: 'Try again' }));
    const sending = screen.getByRole('button', { name: 'Sending…' });
    expect(sending.props.accessibilityState).toMatchObject({ disabled: true, busy: true });
    expect(
      screen.getByRole('button', { name: 'Save for later' }).props.accessibilityState,
    ).toMatchObject({ disabled: true });
    await fireEvent.press(sending);
    await act(() => answer.resolve(ok({ reference: '7KQ-4M2' })));
    expect(invoke).toHaveBeenCalledTimes(2);
  });

  test("didn't send: Save for later keeps it waiting, as saved for later, and leaves", async () => {
    const { props, store, invoke } = await failWith('timeout');
    await fireEvent.press(screen.getByRole('button', { name: 'Save for later' }));
    expect(props.onDone).toHaveBeenCalledTimes(1);
    await waitFor(async () =>
      expect(await store.list('a1')).toEqual([
        expect.objectContaining({ state: 'waiting', savedWhy: 'later' }),
      ]),
    );
    expect(invoke).toHaveBeenCalledTimes(1);
  });

  test('daily limit: the number from the server, saved until tomorrow', async () => {
    const fake = fakeClient(err('rate_limited'));
    fake.rpc.mockImplementation(async (name: string) =>
      name === 'feedback_quota' ? quotaRow(5) : ok([]),
    );
    const { props, store, view } = show({ client: fake.client });
    await view;
    await fireEvent.press(sendButton());
    expect(await screen.findByText("You've sent feedback 5 times today")).toBeTruthy();
    expect(
      screen.getByText('You can send more tomorrow. Anything you write now is saved until then.'),
    ).toBeTruthy();
    expect(fake.rpc).toHaveBeenCalledWith('feedback_quota', {});
    expect(await store.list('a1')).toEqual([
      expect.objectContaining({ state: 'waiting', savedWhy: 'limit' }),
    ]);
    expectAccessible((await view).toJSON() as never);
    await fireEvent.press(screen.getByRole('button', { name: 'Okay' }));
    expect(props.onDone).toHaveBeenCalledTimes(1);
  });

  test('daily limit: until the number is read, or when the read fails, no number', async () => {
    const late = deferred<Result<unknown>>();
    const fake = fakeClient(err('rate_limited'), { feedback_quota: late.promise });
    const shown = show({ client: fake.client });
    await shown.view;
    await fireEvent.press(sendButton());
    expect(await screen.findByText("You've reached today's limit for feedback")).toBeTruthy();
    await act(() => late.resolve(err('network')));
    expect(screen.getByText("You've reached today's limit for feedback")).toBeTruthy();
  });

  test('daily limit: a read that lands after the screen closed changes nothing', async () => {
    const late = deferred<Result<unknown>>();
    const fake = fakeClient(err('rate_limited'), { feedback_quota: late.promise });
    const shown = show({ client: fake.client });
    const view = await shown.view;
    await fireEvent.press(sendButton());
    await screen.findByRole('alert');
    await view.unmount();
    await act(() => late.resolve(quotaRow(5)));
    expect(fake.rpc.mock.calls.filter(([name]) => name === 'feedback_quota')).toHaveLength(1);
  });

  test('daily limit, a visitor: no count is read or shown', async () => {
    const fake = fakeClient(err('rate_limited'));
    const shown = show({ client: fake.client, env: visitorEnv, owner: feedbackOwner(null) });
    await shown.view;
    await fireEvent.press(sendButton());
    expect(await screen.findByText("You've reached today's limit for feedback")).toBeTruthy();
    expect(fake.rpc).not.toHaveBeenCalled();
  });

  test('signed out while sending: saved under the account, and Sign in', async () => {
    const { props, store, view } = await failWith('unauthenticated');
    expectAlert(
      'Please sign in again',
      'Your feedback is saved. After you sign in, it will be waiting under Your feedback.',
    );
    expect(await store.list('a1')).toEqual([
      expect.objectContaining({ state: 'waiting', savedWhy: 'session' }),
    ]);
    expect(await store.list(null)).toEqual([]);
    expectAccessible((await view).toJSON() as never);
    await fireEvent.press(screen.getByRole('button', { name: 'Sign in' }));
    expect(props.onSignIn).toHaveBeenCalledTimes(1);
  });

  test('refused: a plain error with Edit and Save for later', async () => {
    const { props } = await failWith('invalid');
    expectAlert(
      "This feedback can't be sent",
      "Something in it can't go to the team as it is. Edit it, then check it again.",
    );
    await fireEvent.press(screen.getByRole('button', { name: 'Edit' }));
    expect(props.onEdit).toHaveBeenCalledTimes(1);
    await fireEvent.press(screen.getByRole('button', { name: 'Save for later' }));
    expect(props.onDone).toHaveBeenCalledTimes(1);
  });

  test('turned off: a plain error, saved, with Okay and See your feedback', async () => {
    const { props, store } = await failWith('feedback_off');
    expectAlert(
      "The team isn't taking feedback right now",
      'Your feedback is saved under Your feedback in Settings.',
    );
    expect(await store.list('a1')).toHaveLength(1);
    await fireEvent.press(screen.getByRole('button', { name: 'See your feedback' }));
    expect(props.onHistory).toHaveBeenCalledTimes(1);
  });

  test('the icons in the alerts are hidden from screen readers', async () => {
    for (const code of ['network', 'timeout', 'rate_limited', 'unauthenticated']) {
      const { view } = await failWith(code);
      expect(exposedIcons((await view).toJSON() as JsonElement)).toBe(0);
      await (await view).unmount();
    }
  });
});
