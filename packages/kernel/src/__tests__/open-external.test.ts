import { openExternal } from '../native';

// Only native.ts imports react-native; the test reaches it through Jest.
const { Linking, Platform } = jest.requireActual<typeof import('react-native')>('react-native');

const URL = 'https://joujordi.org/2026/12/an-article';

afterEach(() => {
  jest.restoreAllMocks();
  jest.clearAllMocks();
});

describe('openExternal', () => {
  test("opens the link in the phone's own browser, not a view inside the app", async () => {
    const open = jest.spyOn(Linking, 'openURL').mockResolvedValue(undefined);
    await expect(openExternal(URL)).resolves.toEqual({ ok: true, value: undefined });
    expect(open).toHaveBeenCalledWith(URL);
  });

  test('a link the phone cannot open comes back as open_failed', async () => {
    jest.spyOn(Linking, 'openURL').mockRejectedValue(new Error('no handler'));
    await expect(openExternal(URL)).resolves.toEqual({ ok: false, code: 'open_failed' });
  });

  test('refuses anything but a web link before anything opens', async () => {
    const open = jest.spyOn(Linking, 'openURL');
    for (const bad of ['javascript:alert(1)', 'mailto:a@example.com', 'joujordi.org', '']) {
      await expect(openExternal(bad)).resolves.toEqual({ ok: false, code: 'invalid' });
    }
    expect(open).not.toHaveBeenCalled();
  });

  // iOS percent-encodes a backslash, which would make bank.example a user name.
  test.each([
    ['https://bank.example\\@other.example/', 'https://bank.example/@other.example/'],
    ['https://bank.example#@other.example/é', 'https://bank.example/#@other.example/é'],
    ['https://bank.example:x@other.example/a', 'https://other.example/a'],
    ['https:///other.example/@bank.example', 'https://other.example/@bank.example'],
  ])('opens %s where a browser would', async (url, opened) => {
    const open = jest.spyOn(Linking, 'openURL').mockResolvedValue(undefined);
    await openExternal(url);
    expect(open).toHaveBeenCalledWith(opened);
  });

  test('refuses a link that names no site', async () => {
    const open = jest.spyOn(Linking, 'openURL');
    await expect(openExternal('https://///')).resolves.toEqual({ ok: false, code: 'invalid' });
    await expect(openExternal('https://bank.example@/')).resolves.toMatchObject({ ok: false });
    expect(open).not.toHaveBeenCalled();
  });

  test('on the web it opens a new tab with no link back to the app', async () => {
    const os = Platform.OS;
    const open = jest.fn(() => null);
    const g = globalThis as { window?: unknown };
    const before = g.window;
    Object.defineProperty(Platform, 'OS', { value: 'web', configurable: true });
    g.window = { open };
    try {
      await expect(openExternal(URL)).resolves.toEqual({ ok: true, value: undefined });
      expect(open).toHaveBeenCalledWith(URL, '_blank', 'noopener');
    } finally {
      Object.defineProperty(Platform, 'OS', { value: os, configurable: true });
      g.window = before;
    }
  });
});
