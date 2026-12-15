// Meta-test for tools/jest/setup.js: the guard must stop real network calls in every test.
describe('network guard', () => {
  test('an unmocked fetch fails with a clear message', () => {
    expect(() => fetch('https://example.com')).toThrow(/Network call through fetch in a test/);
  });

  test('XMLHttpRequest and WebSocket fail too', () => {
    expect(() => new XMLHttpRequest()).toThrow(/XMLHttpRequest/);
    expect(() => new WebSocket('wss://example.com')).toThrow(/WebSocket/);
  });

  test('a mocked fetch works', async () => {
    const spy = jest.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('ok'));
    await expect(fetch('https://example.com').then((r) => r.text())).resolves.toBe('ok');
    spy.mockRestore();
  });

  test('Supabase variables are cleared', () => {
    expect(Object.keys(process.env).filter((k) => k.startsWith('EXPO_PUBLIC_SUPABASE_'))).toEqual(
      [],
    );
  });

  test('the time zone is America/Chicago', () => {
    // January 1, 2026 at 12:00 UTC is 06:00 in Chicago (UTC-6, standard time).
    expect(new Date(Date.UTC(2026, 0, 1, 12)).getHours()).toBe(6);
  });
});
