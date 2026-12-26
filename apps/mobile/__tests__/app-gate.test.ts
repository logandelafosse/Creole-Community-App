import { waitFor } from '@testing-library/react-native';

import { appGate } from '@/gate/appGate';
import { sentCodeStore } from '@/gate/sentCode';

type Fakes = typeof import('../test-utils/gateFakes');

jest.mock('@/session', () => {
  const { fakeAccountClient } = jest.requireActual<Fakes>('../test-utils/gateFakes');
  const fake = fakeAccountClient({ signedIn: false });
  return { fake, getClient: () => fake.client };
});
const { fake } = jest.requireMock<{ fake: ReturnType<Fakes['fakeAccountClient']> }>('@/session');

const mockValues = new Map<string, string>();
const mockStorage = {
  getItem: async (key: string) => mockValues.get(key) ?? null,
  setItem: async (key: string, value: string) => void mockValues.set(key, value),
  removeItem: async (key: string) => void mockValues.delete(key),
};
jest.mock('@/storage', () => ({
  deviceStorage: () => mockStorage,
  deviceLanguageStore: () => ({ load: async () => 'en', save: async () => undefined }),
}));

describe("the app's gate", () => {
  test('forgets the address a code went to at sign-in and at sign-out', async () => {
    // The store the sign-in screen saves in.
    const store = sentCodeStore(mockStorage);
    const sent = { email: 'name@example.com', sentAt: Date.now() };
    appGate.start();
    await waitFor(() => expect(appGate.decision()).toEqual({ kind: 'step', step: '/sign-in' }));
    await store.save(sent, store.epoch());
    expect(await store.load()).toEqual(sent);

    fake.setSignedIn(true);
    await waitFor(() => expect(appGate.decision()).toEqual({ kind: 'app' }));
    expect(await store.load()).toBeNull();
    expect([...mockValues.values()].join()).not.toContain(sent.email);

    await store.save(sent, store.epoch());
    fake.setSignedIn(false);
    expect(await store.load()).toBeNull();
  });
});
