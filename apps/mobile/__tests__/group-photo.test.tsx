import { err, ok, type Client } from '@kv/kernel';
import type { GroupView } from '@kv/groups';
import { PortalHost } from '@kv/ui/native';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { Text } from 'react-native';

import {
  hostElements,
  smallTouchTargets,
  unlabeledControls,
} from '../../../tools/jest/a11y-helpers';

import { useGroupsVersion } from '@/groups/changed';
import { GroupPhoto } from '@/groups/GroupPhoto';
import { clearAvatarCache } from '@/media/avatars';

const mockPick = jest.fn();
const mockUpload = jest.fn();
jest.mock('@kv/media/native', () => ({
  pickPhoto: (purpose: string) => mockPick(purpose),
  uploadFromDevice: (_client: unknown, uri: string, purpose: string) => mockUpload(uri, purpose),
}));

const group = (photoMediaId: string | null): GroupView => ({
  id: 'g1',
  name: 'Porch Talk',
  description: null,
  photoMediaId,
  visibility: 'public',
  joinPolicy: 'open',
  memberCount: 3,
  myRole: 'owner',
  membership: 'owner',
  may: { read: true, post: true, join: false, leave: false, seeMembers: true },
});

function fakeClient(answer: () => unknown = () => ok(null)) {
  const rpc = jest.fn(async (_name: string, _args: unknown) => answer());
  const view = async () =>
    ok([
      { media_id: 'p0', purpose: 'group', bucket: 'media', path: 'a/p0', width: 9, height: 9 },
      { media_id: 'p9', purpose: 'group', bucket: 'media', path: 'a/p9', width: 9, height: 9 },
    ]);
  const storage = { publicUrl: (_b: string, path: string) => `https://photos.test/${path}` };
  return { client: { rpc, view, storage } as unknown as Client, rpc };
}

// How often the groups lists were told to read again.
function Version() {
  return <Text testID="version">{useGroupsVersion()}</Text>;
}
const version = () => Number(screen.getByTestId('version').children.join(''));

const reload = jest.fn();

const tree = (client: Client, photo: string | null) => (
  <>
    <GroupPhoto client={client} group={group(photo)} reload={reload} />
    <PortalHost />
    <Version />
  </>
);

const button = (name: string) => screen.getByRole('button', { name });
const shown = () =>
  hostElements(screen.toJSON() as Parameters<typeof hostElements>[0])
    .filter((el) => el.type === 'Image')
    .map((el) => (el.props.source as { uri: string }).uri);

beforeEach(() => {
  mockPick.mockReset();
  mockUpload.mockReset();
  reload.mockReset();
  clearAvatarCache();
});

describe('GroupPhoto', () => {
  test('a group with no photo gets one: picked, uploaded, set, and shown', async () => {
    const { client, rpc } = fakeClient();
    mockPick.mockResolvedValue(ok('file:///porch.jpg'));
    mockUpload.mockResolvedValue(ok('p1'));
    const { toJSON } = await render(tree(client, null));
    const before = version();
    expect(screen.queryByRole('button', { name: 'Remove photo' })).toBeNull();
    await fireEvent.press(button('Add a photo'));
    await waitFor(() =>
      expect(rpc).toHaveBeenCalledWith('set_group_photo', { group: 'g1', photo: 'p1' }),
    );
    expect(mockPick).toHaveBeenCalledWith('group');
    expect(mockUpload).toHaveBeenCalledWith('file:///porch.jpg', 'group');
    expect(await screen.findByRole('button', { name: 'Change photo' })).toBeTruthy();
    expect(shown()).toEqual(['file:///porch.jpg']);
    expect(version()).toBe(before + 1);
    expect(unlabeledControls(toJSON())).toEqual([]);
    expect(smallTouchTargets(toJSON())).toEqual([]);
  });

  test('removing asks first, then shows no photo', async () => {
    const { client, rpc } = fakeClient();
    await render(tree(client, 'p0'));
    await waitFor(() => expect(shown()).toEqual(['https://photos.test/a/p0/thumb.jpg']));
    await fireEvent.press(button('Remove photo'));
    expect(screen.getByText('Remove the photo of Porch Talk?')).toBeTruthy();
    expect(rpc).not.toHaveBeenCalled();
    await fireEvent.press(screen.getByTestId('manage-photo-remove-confirm'));
    expect(rpc).toHaveBeenCalledWith('set_group_photo', { group: 'g1' });
    expect(await screen.findByRole('button', { name: 'Add a photo' })).toBeTruthy();
    expect(shown()).toEqual([]);
  });

  test('closing the picker changes nothing', async () => {
    const { client, rpc } = fakeClient();
    mockPick.mockResolvedValue(ok(null));
    await render(tree(client, null));
    await fireEvent.press(button('Add a photo'));
    expect(mockUpload).not.toHaveBeenCalled();
    expect(rpc).not.toHaveBeenCalled();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  test('a failed upload says why and keeps the photo there was', async () => {
    const { client, rpc } = fakeClient();
    mockPick.mockResolvedValue(ok('file:///new.jpg'));
    mockUpload.mockResolvedValue(err('unreadable_image'));
    await render(tree(client, 'p0'));
    await fireEvent.press(button('Change photo'));
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(rpc).not.toHaveBeenCalled();
    await waitFor(() => expect(shown()).toEqual(['https://photos.test/a/p0/thumb.jpg']));
  });

  test('a refusal keeps the photo; a lost answer also has the lists look again', async () => {
    let code = 'forbidden';
    const { client } = fakeClient(() => err(code));
    mockPick.mockResolvedValue(ok('file:///new.jpg'));
    mockUpload.mockResolvedValue(ok('p1'));
    await render(tree(client, 'p0'));
    const before = version();
    await fireEvent.press(button('Change photo'));
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(version()).toBe(before);
    expect(reload).not.toHaveBeenCalled();
    code = 'network';
    await fireEvent.press(button('Change photo'));
    await waitFor(() => expect(version()).toBe(before + 1));
    expect(reload).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(shown()).toEqual(['https://photos.test/a/p0/thumb.jpg']));
  });

  test('a second quick press opens one picker', async () => {
    const { client } = fakeClient();
    mockPick.mockReturnValue(new Promise(() => {}));
    await render(tree(client, null));
    await fireEvent.press(button('Add a photo'));
    await fireEvent.press(button('Add a photo'));
    expect(mockPick).toHaveBeenCalledTimes(1);
  });

  test('leaving during the upload still sets the photo and tells the lists', async () => {
    const { client, rpc } = fakeClient();
    let finish: (value: unknown) => void = () => {};
    mockPick.mockResolvedValue(ok('file:///porch.jpg'));
    mockUpload.mockReturnValue(new Promise((resolve) => (finish = resolve)));
    const { rerender } = await render(tree(client, null));
    const before = version();
    await fireEvent.press(button('Add a photo'));
    expect(await screen.findByText('Adding your photo')).toBeTruthy();
    await rerender(<Version />);
    await act(async () => finish(ok('p1')));
    expect(rpc).toHaveBeenCalledWith('set_group_photo', { group: 'g1', photo: 'p1' });
    expect(version()).toBe(before + 1);
  });

  test('once the group is read again, its own photo wins', async () => {
    const { client } = fakeClient();
    mockPick.mockResolvedValue(ok('file:///porch.jpg'));
    mockUpload.mockResolvedValue(ok('p1'));
    const { rerender } = await render(tree(client, 'p0'));
    await fireEvent.press(button('Change photo'));
    await waitFor(() => expect(shown()).toEqual(['file:///porch.jpg']));
    await rerender(tree(client, 'p9'));
    await waitFor(() => expect(shown()).toEqual(['https://photos.test/a/p9/thumb.jpg']));
  });

  test('a photo set here is forgotten once a later read has none, as before it was set', async () => {
    const { client } = fakeClient();
    mockPick.mockResolvedValue(ok('file:///porch.jpg'));
    mockUpload.mockResolvedValue(ok('p1'));
    const { rerender } = await render(tree(client, null));
    await fireEvent.press(button('Add a photo'));
    await waitFor(() => expect(reload).toHaveBeenCalledTimes(1));
    await rerender(tree(client, 'p1'));
    expect(shown()).toEqual(['file:///porch.jpg']);
    await rerender(tree(client, null));
    expect(shown()).toEqual([]);
    expect(button('Add a photo')).toBeTruthy();
  });
});
