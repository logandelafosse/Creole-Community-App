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

  it('keeps every chunk under the limit in UTF-8 bytes, never splitting a character', async () => {
    const { store, items } = memoryStore();
    const storage = chunkedStorage(store);
    // Emoji take four bytes (two UTF-16 units); accented letters take two.
    const text = `${'🎻'.repeat(CHUNK_SIZE / 2 + 1)} Zoë 🎻 ${'é'.repeat(CHUNK_SIZE)}`;
    await storage.setItem('draft', text);
    const parts = [...items.entries()].filter(([k]) => k !== 'draft.n').map(([, v]) => v);
    expect(parts.length).toBe(Number(items.get('draft.n')));
    for (const part of parts) {
      expect(Buffer.byteLength(part, 'utf8')).toBeLessThanOrEqual(CHUNK_SIZE);
      expect(part).not.toMatch(/^[\uDC00-\uDFFF]|[\uD800-\uDBFF]$/);
    }
    await expect(storage.getItem('draft')).resolves.toBe(text);
  });

  it('a write cut short leaves a value that reads as none and removes whole', async () => {
    const { store, items } = memoryStore();
    const set = store.setItemAsync;
    store.setItemAsync = async (k, v) => {
      if (k === 'draft.1') throw new Error('killed');
      await set(k, v);
    };
    const storage = chunkedStorage(store);
    await expect(storage.setItem('draft', 'z'.repeat(CHUNK_SIZE * 2))).rejects.toThrow('killed');
    await expect(storage.getItem('draft')).resolves.toBeNull();
    await storage.removeItem('draft');
    expect(items.size).toBe(0);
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
