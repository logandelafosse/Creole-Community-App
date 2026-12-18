import { shareUrl } from '../native';

// Only native.ts imports react-native; the test reaches it through Jest.
const { Platform, Share } = jest.requireActual<typeof import('react-native')>('react-native');

const URL = 'https://links.example.com/p/3f1c2b9e-8a4d-4c1e-9b2a-7d6e5f4a3b21';

afterEach(() => jest.restoreAllMocks());

describe('shareUrl', () => {
  test("opens the phone's share sheet with the link", async () => {
    const share = jest
      .spyOn(Share, 'share')
      .mockResolvedValue({ action: Share.sharedAction, activityType: undefined });
    await expect(shareUrl(URL)).resolves.toEqual({ ok: true, value: 'shared' });
    expect(share).toHaveBeenCalledWith(Platform.OS === 'ios' ? { url: URL } : { message: URL });
  });

  test('closing the sheet is not an error', async () => {
    jest
      .spyOn(Share, 'share')
      .mockResolvedValue({ action: Share.dismissedAction, activityType: undefined });
    await expect(shareUrl(URL)).resolves.toEqual({ ok: true, value: 'dismissed' });
  });

  test('a failing sheet comes back as share_failed', async () => {
    jest.spyOn(Share, 'share').mockRejectedValue(new Error('no activity'));
    await expect(shareUrl(URL)).resolves.toEqual({ ok: false, code: 'share_failed' });
  });
});
