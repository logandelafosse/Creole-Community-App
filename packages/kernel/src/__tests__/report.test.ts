import {
  configureReporting,
  isReportingEnabled,
  report,
  scrubContext,
  scrubError,
  scrubText,
  type ReportContext,
  type ReportProvider,
} from '../index';

const jwt = ['eyJhbGciOiJIUzI1NiJ9', 'eyJzdWIiOiIxMjMifQ', 'c2lnbmF0dXJl'].join('.');

describe('report scrubber', () => {
  test('removes email addresses, tokens and keys from text', () => {
    const text =
      `Failed for jean@example.com with ${jwt} and Bearer abc.def ` +
      `key ${'sb_' + 'secret_'}x1y2 and https://x.test/cb?code=123&state=1`;
    const out = scrubText(text);
    expect(out).not.toContain('jean@example.com');
    expect(out).not.toContain(jwt);
    expect(out).not.toContain('abc.def');
    expect(out).not.toContain('x1y2');
    expect(out).not.toContain('code=123');
    expect(out).toContain('[email]');
    expect(out).toContain('state=1');
  });

  test("removes ids, but not the app's folder in an iOS stack trace", () => {
    const id = '3F2504E0-4f89-41d3-9a0c-0305e82c3301';
    expect(scrubText(`profiles?id=eq.${id} failed`)).toBe('profiles?id=eq.[id] failed');
    expect(scrubText(`eq.%22${id}%22 user_${id}`)).toBe('eq.%22[id]%22 user_[id]');
    const frame = `at x (/var/containers/Bundle/Application/${id}/Nouzot.app/main.jsbundle:1:2)`;
    expect(scrubText(frame)).toBe(frame);
  });

  test('keeps only route, module and code from the context', () => {
    const safe = scrubContext({
      route: '/post/[id]',
      module: 'content',
      code: 'rate_limited',
      text: 'My post body',
      body: 'Message text',
      email: 'jean@example.com',
      token: jwt,
      accessToken: jwt,
      nested: { text: 'hidden' },
    });
    expect(safe).toEqual({ route: '/post/[id]', module: 'content', code: 'rate_limited' });
  });

  test('scrubs and shortens allowed fields too', () => {
    const safe = scrubContext({ route: `/x?token=${jwt}`, code: 'a'.repeat(500) });
    expect(safe.route).toBe('/x?token=[token]');
    expect(safe.code).toHaveLength(120);
  });

  test('drops non-string values', () => {
    expect(scrubContext({ route: 42, module: { a: 1 } } as unknown as ReportContext)).toEqual({});
  });

  test('scrubs error messages and stacks; non-errors keep only their type', () => {
    const err = new Error('lookup failed for jean@example.com');
    const out = scrubError(err);
    expect(out.message).toBe('lookup failed for [email]');
    expect(out.stack).not.toContain('jean@example.com');
    expect(scrubError('secret post text')).toEqual({
      name: 'NonError',
      message: 'Thrown value of type string',
    });
  });
});

describe('report', () => {
  const capture = jest.fn();
  const provider: ReportProvider = { capture };

  beforeEach(() => capture.mockClear());

  test('is off in Jest even when the app turns it on', () => {
    configureReporting({ provider, release: '1.0', environment: 'dev', enabled: true });
    expect(isReportingEnabled()).toBe(false);
    report(new Error('x'));
    expect(capture).not.toHaveBeenCalled();
  });

  describe('outside Jest', () => {
    const worker = process.env.JEST_WORKER_ID;
    beforeEach(() => {
      delete process.env.JEST_WORKER_ID;
    });
    afterEach(() => {
      process.env.JEST_WORKER_ID = worker;
      configureReporting({ provider: null, release: 'x', environment: 'x', enabled: false });
    });

    test('sends a scrubbed error with release and environment tags', () => {
      configureReporting({ provider, release: '0.1.0', environment: 'production', enabled: true });
      report(new Error('bad token ' + jwt), { route: '/home', module: 'feed', text: 'post' });
      expect(capture).toHaveBeenCalledWith(
        expect.objectContaining({ name: 'Error', message: 'bad token [token]' }),
        { route: '/home', module: 'feed' },
        { release: '0.1.0', environment: 'production' },
      );
    });

    test('does nothing when disabled or without a provider', () => {
      configureReporting({ provider, release: '1', environment: 'dev', enabled: false });
      report(new Error('x'));
      configureReporting({ provider: null, release: '1', environment: 'dev', enabled: true });
      report(new Error('x'));
      expect(capture).not.toHaveBeenCalled();
    });

    test('never throws when the provider fails', () => {
      capture.mockImplementation(() => {
        throw new Error('provider down');
      });
      configureReporting({ provider, release: '1', environment: 'dev', enabled: true });
      expect(() => report(new Error('x'))).not.toThrow();
    });
  });
});
