import { err, ok, type Client } from '@kv/kernel';
import { errorText } from '@kv/localization';
import { PortalHost } from '@kv/ui/native';
import { act, configure, fireEvent, render, screen } from '@testing-library/react-native';

import { smallTouchTargets, unlabeledControls } from '../../../../../tools/jest/a11y-helpers';
import { deferred } from '../../../../../tools/jest/deferred';
import { watchGate } from '../../../../../tools/jest/watchGate';
import { ChatPeopleButton } from '../../native';

configure({ defaultIncludeHiddenElements: true });
afterEach(() => jest.restoreAllMocks());

const person = (id: string, name: string | null, me = false) => ({
  actor_id: id,
  name,
  avatar_media_id: null,
  me,
});
const PEOPLE = [person('a1', 'Ada', true), person('b1', 'Ben'), person('c1', null)];

function setup(answer: () => unknown = () => ok(PEOPLE)) {
  const rpc = jest.fn(async () => answer());
  const onOpen = jest.fn();
  const show = () =>
    render(
      <>
        <ChatPeopleButton
          client={{ rpc } as unknown as Client}
          conversationId="g1"
          onOpen={onOpen}
        />
        <PortalHost />
      </>,
    );
  return { rpc, onOpen, show };
}
const open = () => fireEvent.press(screen.getByRole('button', { name: "Who's in this chat" }));

test('shows who is in the chat, and opens a profile', async () => {
  const { rpc, onOpen, show } = setup();
  const view = await show();
  expect(smallTouchTargets(view.toJSON())).toEqual([]);
  expect(rpc).not.toHaveBeenCalled();
  await open();
  expect(rpc).toHaveBeenCalledWith('group_chat_people', { conversation: 'g1' });
  expect(await screen.findByRole('header', { name: 'In this chat' })).toBeTruthy();
  expect(screen.getByLabelText('Ada, You')).toBeTruthy();
  // Neither I nor a hidden profile is a link.
  expect(screen.queryByRole('button', { name: 'Ada, You' })).toBeNull();
  expect(screen.getByTestId('chat-person-c1')).toHaveAccessibleName('Member');
  expect(screen.queryByRole('button', { name: 'Member' })).toBeNull();
  expect(unlabeledControls(view.toJSON())).toEqual([]);
  await fireEvent.press(screen.getByRole('button', { name: 'Ben' }));
  expect(onOpen).toHaveBeenCalledWith('b1');
  expect(screen.queryByRole('header', { name: 'In this chat' })).toBeNull();
});

test('a failed read says why and can be tried again', async () => {
  const answers = [err('network'), ok(PEOPLE)];
  const { show } = setup(() => answers.shift());
  await show();
  await open();
  expect(await screen.findByText(errorText('network'))).toBeTruthy();
  await fireEvent.press(screen.getByRole('button', { name: 'Try again' }));
  expect(await screen.findByText('Ben')).toBeTruthy();
});

test('opened again, it reads again, and an older answer that comes last is dropped', async () => {
  const first = deferred<unknown>();
  const answers = [first.promise, ok([person('b1', 'Ben')])];
  const { rpc, show } = setup(() => answers.shift());
  await show();
  await open();
  await fireEvent.press(screen.getByRole('button', { name: 'Close' }));
  await open();
  expect(rpc).toHaveBeenCalledTimes(2);
  expect(await screen.findByText('Ben')).toBeTruthy();
  await act(() => first.resolve(ok([person('z1', 'Zoe')])));
  expect(screen.queryByText('Zoe')).toBeNull();
  expect(screen.getByText('Ben')).toBeTruthy();
});

test('an answer after the screen closed is dropped', async () => {
  const gate = watchGate('people');
  const late = deferred<unknown>();
  const { show } = setup(() => late.promise);
  const view = await show();
  await open();
  await view.unmount();
  await act(() => late.resolve(ok(PEOPLE)));
  expect(await gate.outcomes[0]).toBe(false);
  expect(gate.applied).not.toHaveBeenCalled();
});

test('without a client it is disabled', async () => {
  await render(<ChatPeopleButton client={null} conversationId="g1" onOpen={jest.fn()} />);
  expect(screen.getByRole('button', { name: "Who's in this chat" })).toBeDisabled();
});
