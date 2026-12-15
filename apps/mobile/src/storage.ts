// Where the session lives on this device. Phones keep it in the secure
// keychain/keystore; web keeps it in localStorage. The kernel client takes it
// as its StorageAdapter.
import type { StorageAdapter } from '@kv/kernel';
import type { LanguageStore } from '@kv/localization';
import * as SecureStore from 'expo-secure-store';
import { Platform } from 'react-native';

/** Secure store values are small (about 2 KB), and a session can be larger. */
export const CHUNK_SIZE = 1800;

export type SecureStoreLike = {
  getItemAsync(key: string): Promise<string | null>;
  setItemAsync(key: string, value: string): Promise<void>;
  deleteItemAsync(key: string): Promise<void>;
};

/** Splits each value into chunks under the secure store's size limit. */
export function chunkedStorage(store: SecureStoreLike): StorageAdapter {
  const countKey = (key: string) => `${key}.n`;
  const partKey = (key: string, i: number) => `${key}.${i}`;

  async function remove(key: string) {
    const count = Number((await store.getItemAsync(countKey(key))) ?? 0);
    for (let i = 0; i < count; i += 1) await store.deleteItemAsync(partKey(key, i));
    await store.deleteItemAsync(countKey(key));
  }

  return {
    async getItem(key) {
      const raw = await store.getItemAsync(countKey(key));
      if (raw === null) return null;
      const parts: string[] = [];
      for (let i = 0; i < Number(raw); i += 1) {
        const part = await store.getItemAsync(partKey(key, i));
        if (part === null) return null;
        parts.push(part);
      }
      return parts.join('');
    },
    async setItem(key, value) {
      await remove(key);
      const count = Math.max(1, Math.ceil(value.length / CHUNK_SIZE));
      for (let i = 0; i < count; i += 1) {
        await store.setItemAsync(
          partKey(key, i),
          value.slice(i * CHUNK_SIZE, (i + 1) * CHUNK_SIZE),
        );
      }
      await store.setItemAsync(countKey(key), String(count));
    },
    removeItem: remove,
  };
}

const webStorage: StorageAdapter = {
  getItem: (key) => (typeof localStorage === 'undefined' ? null : localStorage.getItem(key)),
  setItem: (key, value) => {
    if (typeof localStorage !== 'undefined') localStorage.setItem(key, value);
  },
  removeItem: (key) => {
    if (typeof localStorage !== 'undefined') localStorage.removeItem(key);
  },
};

export function deviceStorage(): StorageAdapter {
  return Platform.OS === 'web' ? webStorage : chunkedStorage(SecureStore);
}

const LANGUAGE_KEY = 'kv.ui_language';

/** Where this phone keeps the UI language chosen on the first screen. */
export function deviceLanguageStore(storage: StorageAdapter = deviceStorage()): LanguageStore {
  return {
    load: async () => storage.getItem(LANGUAGE_KEY),
    save: async (lang) => {
      await storage.setItem(LANGUAGE_KEY, lang);
    },
  };
}
