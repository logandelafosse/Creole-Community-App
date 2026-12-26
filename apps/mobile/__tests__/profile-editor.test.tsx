import { err, ok, type Client, type Result } from '@kv/kernel';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';

import { ProfileEditor } from '@/profile/ProfileEditor';
import { clearMyProfile, loadMyProfile, myProfile, setMyProfile } from '@/profile/store';
import { expectAccessible } from '../../../tools/jest/a11y-helpers';
import { deferred } from '../../../tools/jest/deferred';

const mockPick = jest.fn();
const mockUpload = jest.fn();
jest.mock('@kv/media/native', () => ({
  pickPhoto: (purpose: string) => mockPick(purpose),
  uploadFromDevice: (_client: unknown, uri: string, purpose: string) => mockUpload(uri, purpose),
}));

type Row = Record<string, unknown>;

function fakeClient(start: Row = {}) {
  let row: Row = {
    actor_id: 'a1',
    display_name: null,
    avatar_media_id: null,
    bio: null,
    place: null,
    languages: null,
    kv_level: null,
    setup_done: false,
    ...start,
  };
  const rpc = jest.fn(async (name: string, args: { patch: Row }) => {
    if (name !== 'update_my_profile') return err('not_found');
    row = { ...row, ...args.patch, setup_done: true };
    return ok(null);
  });
  const view = jest.fn(async (name: string) =>
    name === 'my_profile'
      ? ok([row])
      : ok([
          { media_id: 'm1', purpose: 'avatar', bucket: 'media', path: 'u/m1', width: 1, height: 1 },
        ]),
  );
  const storage = { publicUrl: (_b: string, path: string) => `https://cdn/${path}` };
  return { client: { rpc, view, storage } as unknown as Client, rpc };
}

beforeEach(() => {
  setMyProfile(null);
  mockPick.mockReset();
  mockUpload.mockReset();
});

describe('profile editor', () => {
  test('the sign-up step finishes with only a name', async () => {
    const { client, rpc } = fakeClient();
    const onDone = jest.fn();
    await render(<ProfileEditor client={client} mode="setup" onDone={onDone} />);
    await fireEvent.changeText(await screen.findByLabelText('Name'), 'Rosa');
    await fireEvent.press(screen.getByTestId('profile-save'));
    await waitFor(() => expect(onDone).toHaveBeenCalled());
    expect(rpc).toHaveBeenCalledWith('update_my_profile', { patch: { display_name: 'Rosa' } });
    expect(myProfile()?.displayName).toBe('Rosa');
  });

  test('a missing name is shown and nothing is sent', async () => {
    const { client, rpc } = fakeClient();
    await render(<ProfileEditor client={client} mode="setup" onDone={jest.fn()} />);
    await screen.findByLabelText('Name');
    await fireEvent.press(screen.getByTestId('profile-save'));
    expect(await screen.findByText('Enter your name.')).toBeTruthy();
    expect(rpc).not.toHaveBeenCalled();
    expectAccessible(screen.toJSON() as never);
  });

  test('skip finishes the step without changing the profile', async () => {
    const { client, rpc } = fakeClient();
    const onDone = jest.fn();
    await render(<ProfileEditor client={client} mode="setup" onDone={onDone} />);
    await fireEvent.press(await screen.findByTestId('profile-skip'));
    await waitFor(() => expect(onDone).toHaveBeenCalled());
    expect(rpc).toHaveBeenCalledWith('update_my_profile', { patch: {} });
  });

  test('an edit shows at once, and only the change is sent', async () => {
    const { client, rpc } = fakeClient({ display_name: 'Rosa', setup_done: true });
    await render(<ProfileEditor client={client} mode="edit" />);
    expect(screen.queryByTestId('profile-skip')).toBeNull();
    await fireEvent.changeText(await screen.findByDisplayValue('Rosa'), 'Rosa B.');
    await fireEvent.press(screen.getByTestId('profile-save'));
    expect(await screen.findByText('Your profile is saved.')).toBeTruthy();
    expect(rpc).toHaveBeenCalledWith('update_my_profile', { patch: { display_name: 'Rosa B.' } });
    expect(myProfile()?.displayName).toBe('Rosa B.');
  });

  test('a picked photo is uploaded as an avatar and saved with the profile', async () => {
    mockPick.mockResolvedValue(ok('file:///a.jpg'));
    mockUpload.mockResolvedValue(ok('m1'));
    const { client, rpc } = fakeClient({ display_name: 'Rosa', setup_done: true });
    await render(<ProfileEditor client={client} mode="edit" />);
    await fireEvent.press(await screen.findByLabelText('Add a photo'));
    await waitFor(() => expect(mockUpload).toHaveBeenCalledWith('file:///a.jpg', 'avatar'));
    expect(await screen.findByLabelText('Change photo')).toBeTruthy();
    await fireEvent.press(screen.getByTestId('profile-save'));
    await waitFor(() =>
      expect(rpc).toHaveBeenCalledWith('update_my_profile', { patch: { avatar_media_id: 'm1' } }),
    );
  });

  test('a failed upload says why and keeps the old photo state', async () => {
    mockPick.mockResolvedValue(ok('file:///big.jpg'));
    mockUpload.mockResolvedValue(err('too_large'));
    const { client } = fakeClient({ display_name: 'Rosa', setup_done: true });
    await render(<ProfileEditor client={client} mode="edit" />);
    await fireEvent.press(await screen.findByLabelText('Add a photo'));
    expect(await screen.findByText('That photo is too large. Try a smaller one.')).toBeTruthy();
    expect(screen.getByLabelText('Add a photo')).toBeTruthy();
  });

  test('closing the picker changes nothing', async () => {
    mockPick.mockResolvedValue(ok(null));
    const { client } = fakeClient({ display_name: 'Rosa', setup_done: true });
    await render(<ProfileEditor client={client} mode="edit" />);
    await fireEvent.press(await screen.findByLabelText('Add a photo'));
    await waitFor(() => expect(mockPick).toHaveBeenCalledWith('avatar'));
    expect(mockUpload).not.toHaveBeenCalled();
  });

  test('a saved photo is shown from its link, and can be removed', async () => {
    const { client, rpc } = fakeClient({
      display_name: 'Rosa',
      avatar_media_id: 'm1',
      setup_done: true,
    });
    await render(<ProfileEditor client={client} mode="edit" />);
    await fireEvent.press(await screen.findByLabelText('Remove photo'));
    await fireEvent.press(screen.getByTestId('profile-save'));
    await waitFor(() =>
      expect(rpc).toHaveBeenCalledWith('update_my_profile', { patch: { avatar_media_id: null } }),
    );
  });

  // The gate calls clearMyProfile when an account signs out (gate-controller.test.ts).
  test('a profile read that ends after a sign-out is not kept', async () => {
    const { client } = fakeClient({ display_name: 'Rosa', setup_done: true });
    const answer = await client.view('my_profile');
    const late = deferred<typeof answer>();
    (client.view as jest.Mock).mockReturnValueOnce(late.promise);
    const read = loadMyProfile(client);
    clearMyProfile();
    await late.resolve(answer);
    await expect(read).resolves.toBeNull();
    expect(myProfile()).toBeNull();
  });

  test.each(['profile-save', 'profile-skip'])(
    '%s that ends after a sign-out keeps nothing and finishes no step',
    async (button) => {
      const { client, rpc } = fakeClient();
      const onDone = jest.fn();
      await render(<ProfileEditor client={client} mode="setup" onDone={onDone} />);
      await fireEvent.changeText(await screen.findByLabelText('Name'), 'Rosa');
      const late = deferred<Result<null>>();
      rpc.mockReturnValueOnce(late.promise);
      await fireEvent.press(screen.getByTestId(button));
      await act(async () => clearMyProfile());
      await act(() => late.resolve(ok(null)));
      expect(rpc).toHaveBeenCalledTimes(1);
      expect(myProfile()).toBeNull();
      expect(onDone).not.toHaveBeenCalled();
    },
  );
});
