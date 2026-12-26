import type { Client } from '@kv/kernel';
import { err, ok } from '@kv/kernel';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';

import { smallTouchTargets, unlabeledControls } from '../../../tools/jest/a11y-helpers';

import { NewGroup } from '@/groups/NewGroup';

const mockPick = jest.fn();
const mockUpload = jest.fn();
jest.mock('@kv/media/native', () => ({
  pickPhoto: (purpose: string) => mockPick(purpose),
  uploadFromDevice: (_client: unknown, uri: string, purpose: string) => mockUpload(uri, purpose),
}));

const allowed = { allowed: true, reason: null, active_days: 31, required_days: 30 };

function fakeClient(eligibility: unknown = ok([allowed]), created: unknown = ok('g9')) {
  const rpc = jest.fn(async (name: string) =>
    name === 'can_create_group' ? eligibility : name === 'create_group' ? created : err('x'),
  );
  return { client: { rpc, view: jest.fn(async () => ok([])) } as unknown as Client, rpc };
}

function show(client: Client | null, onCreated = jest.fn(), onCancel = jest.fn()) {
  return render(
    <NewGroup client={client} onCreated={onCreated} onUnsure={jest.fn()} onCancel={onCancel} />,
  );
}

beforeEach(() => {
  mockPick.mockReset();
  mockUpload.mockReset();
});

describe('NewGroup', () => {
  test('creates a private approval group with a photo and opens it', async () => {
    const { client, rpc } = fakeClient();
    mockPick.mockResolvedValue(ok('file:///porch.jpg'));
    mockUpload.mockResolvedValue(ok('m1'));
    const onCreated = jest.fn();
    const view = await show(client, onCreated);
    await fireEvent.changeText(await screen.findByLabelText('Group name'), ' Fiddle Circle ');
    await fireEvent.changeText(screen.getByLabelText('Description (optional)'), 'Tunes.');
    await fireEvent.press(screen.getByRole('button', { name: 'Add a photo' }));
    await waitFor(() => expect(mockUpload).toHaveBeenCalledWith('file:///porch.jpg', 'group'));
    expect(mockPick).toHaveBeenCalledWith('group');
    await fireEvent.press(screen.getByRole('radio', { name: 'Private' }));
    expect(unlabeledControls(view.toJSON())).toEqual([]);
    expect(smallTouchTargets(view.toJSON())).toEqual([]);
    await fireEvent.press(screen.getByRole('button', { name: 'Create group' }));
    await waitFor(() => expect(onCreated).toHaveBeenCalledWith('g9', true));
    expect(rpc).toHaveBeenCalledWith('create_group', {
      name: 'Fiddle Circle',
      description: 'Tunes.',
      photo: 'm1',
      visibility: 'private',
      join_policy: 'approval',
    });
  });

  test('a private group is joined by asking; the choice for a public one comes back', async () => {
    const { client } = fakeClient();
    await show(client);
    await screen.findByLabelText('Group name');
    const state = (name: string) =>
      screen.getByRole('radio', { name }).props.accessibilityState as object;
    const note = 'People ask to join a private group, and an organizer decides.';
    expect(screen.queryByText(note)).toBeNull();
    await fireEvent.press(screen.getByRole('radio', { name: 'Private' }));
    expect(state('Anyone can join')).toMatchObject({ checked: false, disabled: true });
    expect(state('Organizers approve each request')).toMatchObject({ checked: true });
    expect(screen.getByText(note)).toBeTruthy();
    await fireEvent.press(screen.getByRole('radio', { name: 'Public' }));
    expect(state('Anyone can join')).toMatchObject({ checked: true, disabled: false });
    expect(screen.queryByText(note)).toBeNull();
  });

  test('starts public and open, and needs a name', async () => {
    const { client, rpc } = fakeClient();
    await show(client);
    await screen.findByLabelText('Group name');
    expect(screen.getByRole('radio', { name: 'Public' }).props.accessibilityState.checked).toBe(
      true,
    );
    expect(
      screen.getByRole('radio', { name: 'Anyone can join' }).props.accessibilityState.checked,
    ).toBe(true);
    await fireEvent.press(screen.getByRole('button', { name: 'Create group' }));
    expect(await screen.findByText('Give the group a name.')).toBeTruthy();
    expect(rpc).not.toHaveBeenCalledWith('create_group', expect.anything());
  });

  test('shows the plain reason instead of the form when I may not start one', async () => {
    const { client } = fakeClient(
      ok([{ allowed: false, reason: 'too_few_active_days', active_days: 29, required_days: 30 }]),
    );
    const onCancel = jest.fn();
    await show(client, jest.fn(), onCancel);
    expect(
      await screen.findByText(
        'You can start a group once you have used the app on at least 30 days. Days so far: 29.',
      ),
    ).toBeTruthy();
    expect(screen.queryByLabelText('Group name')).toBeNull();
    await fireEvent.press(screen.getByRole('button', { name: 'Go back' }));
    expect(onCancel).toHaveBeenCalled();
  });

  test('keeps the form and says why when the server refuses', async () => {
    const { client } = fakeClient(ok([allowed]), err('blocked_term'));
    const onCreated = jest.fn();
    await show(client, onCreated);
    await fireEvent.changeText(await screen.findByLabelText('Group name'), 'Some name');
    await fireEvent.press(screen.getByRole('button', { name: 'Create group' }));
    expect(
      await screen.findByText(
        "That includes a word the community doesn't allow. Please change it and try again.",
      ),
    ).toBeTruthy();
    expect(screen.getByLabelText('Group name').props.value).toBe('Some name');
    expect(onCreated).not.toHaveBeenCalled();
  });

  test('two quick presses of Create make one group, and the button stays off', async () => {
    let finish: () => void = () => undefined;
    const { client, rpc } = fakeClient(
      ok([allowed]),
      new Promise((resolve) => {
        finish = () => resolve(ok('g9'));
      }),
    );
    const onCreated = jest.fn();
    await show(client, onCreated);
    await fireEvent.changeText(await screen.findByLabelText('Group name'), 'Once only');
    await act(async () => {
      fireEvent.press(screen.getByRole('button', { name: 'Create group' }));
      fireEvent.press(screen.getByRole('button', { name: 'Create group' }));
    });
    await act(async () => finish());
    await waitFor(() => expect(onCreated).toHaveBeenCalledTimes(1));
    expect(rpc.mock.calls.filter(([n]) => n === 'create_group')).toHaveLength(1);
    expect(
      screen.getByRole('button', { name: 'Create group' }).props.accessibilityState.disabled,
    ).toBe(true);
  });

  test('a failed upload of a new photo says why and keeps the old one', async () => {
    const { client, rpc } = fakeClient();
    mockPick
      .mockResolvedValueOnce(ok('file:///first.jpg'))
      .mockResolvedValueOnce(ok('file:///second.jpg'));
    mockUpload.mockResolvedValueOnce(ok('m1')).mockResolvedValueOnce(err('network'));
    await show(client);
    await fireEvent.changeText(await screen.findByLabelText('Group name'), 'Porch');
    await fireEvent.press(screen.getByRole('button', { name: 'Add a photo' }));
    await fireEvent.press(await screen.findByRole('button', { name: 'Change photo' }));
    await waitFor(() => expect(mockUpload).toHaveBeenCalledTimes(2));
    expect(
      await screen.findByText('You seem to be offline. Check your connection and try again.'),
    ).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Remove photo' })).toBeTruthy();
    await fireEvent.press(screen.getByRole('button', { name: 'Create group' }));
    await waitFor(() =>
      expect(rpc).toHaveBeenCalledWith('create_group', expect.objectContaining({ photo: 'm1' })),
    );
  });

  test('a failed check can be tried again', async () => {
    const { client, rpc } = fakeClient(err('network'));
    await show(client);
    await fireEvent.press(await screen.findByRole('button', { name: 'Try again' }));
    await waitFor(() =>
      expect(rpc.mock.calls.filter(([n]) => n === 'can_create_group')).toHaveLength(2),
    );
  });

  test('says when there is no backend', async () => {
    await show(null);
    expect(screen.getByText("Sign-in isn't set up in this build yet.")).toBeTruthy();
  });
});
