// Deleting the photo files this app made on a phone. The web build's own
// file is tested in files.web.test.ts.
import { discardPhotoFiles, isOwnFile } from '../files';

const mockDeleted: string[] = [];
const mockMissing = new Set<string>();
const mockBroken = new Set<string>();
jest.mock('expo-file-system', () => ({
  Paths: {
    cache: { uri: 'file:///app/Library/Caches/' },
    document: { uri: 'file:///app/Documents' },
  },
  File: class MockFile {
    mockUri: string;
    constructor(mockAt: string) {
      this.mockUri = mockAt;
    }
    get exists() {
      return !mockMissing.has(this.mockUri);
    }
    delete() {
      if (mockBroken.has(this.mockUri)) throw new Error('busy');
      mockDeleted.push(this.mockUri);
    }
  },
}));

beforeEach(() => {
  mockDeleted.length = 0;
  mockMissing.clear();
  mockBroken.clear();
});

const CACHE = 'file:///app/Library/Caches/';

describe('discardPhotoFiles (phone)', () => {
  it("deletes files in the app's cache and document directories, once each", () => {
    discardPhotoFiles([
      `${CACHE}ImagePicker/a.jpg`,
      `${CACHE}ImageManipulator/b.jpg`,
      `${CACHE}ImagePicker/a.jpg`,
      'file:///app/Documents/c.jpg',
      null,
      undefined,
    ]);
    expect(mockDeleted).toEqual([
      `${CACHE}ImagePicker/a.jpg`,
      `${CACHE}ImageManipulator/b.jpg`,
      'file:///app/Documents/c.jpg',
    ]);
  });

  it("never touches a file outside them, such as the picker's original", () => {
    discardPhotoFiles([
      'file:///var/mobile/Media/DCIM/100APPLE/IMG_0001.JPG',
      'content://media/external/images/media/12',
      'ph://ABC-123',
      `${CACHE}../../Documents/../secret.jpg`,
      `${CACHE}ImagePicker/%2E%2E/x.jpg`,
      'file:///app/Library/CachesOther/d.jpg',
      CACHE,
      'blob:http://localhost/1',
    ]);
    expect(mockDeleted).toEqual([]);
  });

  it('a file already gone, or one that will not delete, is skipped without an error', () => {
    mockMissing.add(`${CACHE}gone.jpg`);
    mockBroken.add(`${CACHE}busy.jpg`);
    expect(() =>
      discardPhotoFiles([`${CACHE}gone.jpg`, `${CACHE}busy.jpg`, `${CACHE}ok.jpg`]),
    ).not.toThrow();
    expect(mockDeleted).toEqual([`${CACHE}ok.jpg`]);
  });

  it('isOwnFile needs a file below the directory', () => {
    expect(isOwnFile(`${CACHE}a.jpg`, [CACHE])).toBe(true);
    expect(isOwnFile(CACHE, [CACHE])).toBe(false);
    expect(isOwnFile('file:///other/a.jpg', [CACHE])).toBe(false);
    expect(isOwnFile(`${CACHE}%E0%A4%A.jpg`, [CACHE])).toBe(false);
  });
});
