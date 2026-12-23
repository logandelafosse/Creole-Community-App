// The web build's photo files are blob: URLs held by the page: freeing one is
// revoking it.
import { discardPhotoFiles as discardOnWeb } from '../files.web';

describe('discardPhotoFiles (web)', () => {
  it('revokes blob: URLs and nothing else', () => {
    const revoke = jest.fn();
    const original = URL.revokeObjectURL;
    URL.revokeObjectURL = revoke;
    try {
      discardOnWeb(['blob:http://localhost/1', 'blob:http://localhost/1', 'https://x/y.jpg', null]);
      expect(revoke.mock.calls).toEqual([['blob:http://localhost/1']]);
      revoke.mockImplementation(() => {
        throw new Error('gone');
      });
      expect(() => discardOnWeb(['blob:http://localhost/2'])).not.toThrow();
    } finally {
      URL.revokeObjectURL = original;
    }
  });
});
