import { err, ok, type Client, type Result } from '@kv/kernel';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';

import { expectAccessible } from '../../../../../tools/jest/a11y-helpers';
import { deferred } from '../../../../../tools/jest/deferred';
import {
  createFeedbackStore,
  feedbackOwner,
  newFeedback,
  type FeedbackEnv,
  type FeedbackOwner,
  type WaitingItem,
} from '../../index';
import { ReviewFeedback } from '../../native';
import { fakeClient, idMaker, memberEnv, memoryStorage, visitorEnv } from '../../__tests__/fakes';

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

  test('with no member code to show yet, the row says it is added when sent', async () => {
    const { view } = show({ env: { ...memberEnv, memberCode: null } });
    await view;
    expect(screen.getByText('Member code')).toBeTruthy();
    expect(screen.getByText('Added when you send')).toBeTruthy();
    expect(
      screen.getByText(
        "The code lets the team look into the problem. Your name, posts and messages aren't included.",
      ),
    ).toBeTruthy();
  });

  test('a visitor sees the app version and the browser only, and no email switch', async () => {
    const { view } = show({ env: visitorEnv, owner: feedbackOwner(null) });
    await view;
    expect(screen.getByText('App version')).toBeTruthy();
    expect(screen.getByText('Browser')).toBeTruthy();
    expect(screen.getByText('Firefox, Linux')).toBeTruthy();
    expect(screen.queryByText('App language')).toBeNull();
    expect(screen.queryByText('Member code')).toBeNull();
    expect(screen.queryByRole('switch')).toBeNull();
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
    'a send that ends with %s keeps the item waiting and says it was not sent',
    async (code) => {
      const { view, invoke, props, store } = show();
      invoke.mockResolvedValueOnce(err(code) as never);
      await view;
      await fireEvent.press(sendButton());
      expect(await screen.findByRole('alert')).toHaveTextContent(/Not sent yet/);
      expect(props.onSent).not.toHaveBeenCalled();
      expect(await store.list('a1')).toEqual([
        expect.objectContaining({ state: 'waiting', text: 'The Messages tab stays blank' }),
      ]);
      // The press is offered again, with the same key.
      await fireEvent.press(sendButton());
      await waitFor(() => expect(invoke).toHaveBeenCalledTimes(2));
      expect(invoke.mock.calls[1]?.[1].idempotency_key).toBe(
        invoke.mock.calls[0]?.[1].idempotency_key,
      );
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
