import { err, ok, type Client } from '@kv/kernel';

import {
  draftOf,
  getMyProfile,
  profilePatch,
  skipProfileSetup,
  updateMyProfile,
  validateProfile,
  type MyProfile,
} from '../index';

const row = {
  actor_id: 'a1',
  display_name: 'Rosa',
  avatar_media_id: null,
  bio: 'Hello',
  place: null,
  languages: ['en', 'lou'],
  kv_level: 'learning',
  professions: ['plumber'],
  setup_done: true,
};

const profile: MyProfile = {
  actorId: 'a1',
  displayName: 'Rosa',
  avatarMediaId: null,
  bio: 'Hello',
  place: null,
  languages: ['en', 'lou'],
  kvLevel: 'learning',
  professions: ['plumber'],
  setupDone: true,
};

function fakeClient(viewResult: unknown, rpcResult: unknown = ok(null)) {
  const view = jest.fn(async () => viewResult);
  const rpc = jest.fn(async () => rpcResult);
  return { client: { view, rpc } as unknown as Client, view, rpc };
}

describe('validateProfile', () => {
  it('needs a name', () => {
    expect(validateProfile({ ...draftOf(null), displayName: '   ' })).toEqual({
      displayName: 'required',
    });
  });

  it('counts an accented letter once', () => {
    const name = 'é'.normalize('NFD').repeat(60);
    expect(validateProfile({ ...draftOf(null), displayName: name })).toEqual({});
    expect(validateProfile({ ...draftOf(null), displayName: `${name}x` })).toEqual({
      displayName: 'too_long',
    });
  });

  it('limits the bio, place and languages', () => {
    const errors = validateProfile({
      ...draftOf(null),
      displayName: 'Rosa',
      bio: 'x'.repeat(501),
      place: 'x'.repeat(81),
      languages: Array.from({ length: 11 }, (_, i) => `l${i}`),
    });
    expect(errors).toEqual({ bio: 'too_long', place: 'too_long', languages: 'too_long' });
  });
});

describe('profilePatch', () => {
  it('sends nothing when nothing changed', () => {
    expect(profilePatch(profile, draftOf(profile))).toEqual({});
  });

  it('ignores the order of languages', () => {
    expect(profilePatch(profile, { ...draftOf(profile), languages: ['lou', 'en'] })).toEqual({});
  });

  it('sends professions when one is added or taken off, whatever their order', () => {
    const two = { ...profile, professions: ['plumber' as const, 'nurse' as const] };
    expect(profilePatch(two, { ...draftOf(two), professions: ['nurse', 'plumber'] })).toEqual({});
    expect(profilePatch(two, { ...draftOf(two), professions: ['nurse'] })).toEqual({
      professions: ['nurse'],
    });
    expect(profilePatch(two, { ...draftOf(two), professions: [] })).toEqual({ professions: [] });
  });

  it('sends only changed fields, with empty text as null', () => {
    const draft = { ...draftOf(profile), bio: '  ', place: ' Opelousas ', kvLevel: null };
    expect(profilePatch(profile, draft)).toEqual({
      bio: null,
      place: 'Opelousas',
      kv_level: null,
    });
  });

  it('sends every filled field for a first save', () => {
    const draft = { ...draftOf(null), displayName: ' Rosa ', languages: ['fr', 'fr'] };
    expect(profilePatch(null, draft)).toEqual({ display_name: 'Rosa', languages: ['fr'] });
  });
});

describe('getMyProfile', () => {
  it('shapes the row', async () => {
    const { client, view } = fakeClient(ok([row]));
    await expect(getMyProfile(client)).resolves.toEqual(ok(profile));
    expect(view).toHaveBeenCalledWith('my_profile');
  });

  it('drops an unknown level or profession and fills empty languages', async () => {
    const { client } = fakeClient(
      ok([{ ...row, kv_level: 'expert', languages: null, professions: ['wizard', 'nurse'] }]),
    );
    const res = await getMyProfile(client);
    expect(res).toEqual(
      ok(expect.objectContaining({ kvLevel: null, languages: [], professions: ['nurse'] })),
    );
  });

  it('is not_found with no row', async () => {
    const { client } = fakeClient(ok([]));
    await expect(getMyProfile(client)).resolves.toEqual(err('not_found'));
  });

  it('passes on a read error', async () => {
    const { client } = fakeClient(err('network'));
    await expect(getMyProfile(client)).resolves.toEqual(err('network'));
  });
});

describe('updateMyProfile', () => {
  it('does not call the server with field errors', async () => {
    const { client, rpc } = fakeClient(ok([row]));
    const res = await updateMyProfile(client, profile, { ...draftOf(profile), displayName: '' });
    expect(res).toEqual(err('invalid', { fields: { displayName: 'required' } }));
    expect(rpc).not.toHaveBeenCalled();
  });

  it('saves the changes and returns the profile as saved', async () => {
    const { client, rpc } = fakeClient(ok([{ ...row, bio: 'New' }]));
    const res = await updateMyProfile(client, profile, { ...draftOf(profile), bio: 'New' });
    expect(rpc).toHaveBeenCalledWith('update_my_profile', { patch: { bio: 'New' } });
    expect(res).toEqual(ok({ ...profile, bio: 'New' }));
  });

  it('passes on a server error', async () => {
    const { client } = fakeClient(ok([row]), err('forbidden'));
    const res = await updateMyProfile(client, profile, { ...draftOf(profile), bio: 'New' });
    expect(res).toEqual(err('forbidden'));
  });
});

describe('skipProfileSetup', () => {
  it('sends an empty patch', async () => {
    const { client, rpc } = fakeClient(ok([]));
    await expect(skipProfileSetup(client)).resolves.toEqual(ok(null));
    expect(rpc).toHaveBeenCalledWith('update_my_profile', { patch: {} });
  });

  it('passes on an error', async () => {
    const { client } = fakeClient(ok([]), err('unauthenticated'));
    await expect(skipProfileSetup(client)).resolves.toEqual(err('unauthenticated'));
  });
});
