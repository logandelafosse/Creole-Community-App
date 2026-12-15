import { CHUNK_SIZE, chunkedStorage, type SecureStoreLike } from '@/storage';

jest.mock('expo-secure-store', () => ({}));

function memoryStore() {
  const items = new Map<string, string>();
  const store: SecureStoreLike = {
    getItemAsync: async (k) => items.get(k) ?? null,
    setItemAsync: async (k, v) => void items.set(k, v),
    deleteItemAsync: async (k) => void items.delete(k),
  };
  return { store, items };
}

describe('session storage on phones', () => {
  it('splits a large session under the secure store limit and joins it back', async () => {
    const { store, items } = memoryStore();
    const storage = chunkedStorage(store);
    const session = 'x'.repeat(CHUNK_SIZE * 2 + 10);
    await storage.setItem('sb-auth', session);
    expect(items.get('sb-auth.n')).toBe('3');
    expect([...items.values()].every((v) => v.length <= CHUNK_SIZE)).toBe(true);
    await expect(storage.getItem('sb-auth')).resolves.toBe(session);
  });

  it('removes every chunk, and a shorter value leaves no old chunks behind', async () => {
    const { store, items } = memoryStore();
    const storage = chunkedStorage(store);
    await storage.setItem('k', 'y'.repeat(CHUNK_SIZE * 3));
    await storage.setItem('k', 'short');
    expect([...items.keys()].sort()).toEqual(['k.0', 'k.n']);
    await storage.removeItem('k');
    expect(items.size).toBe(0);
    await expect(storage.getItem('k')).resolves.toBeNull();
  });
});
