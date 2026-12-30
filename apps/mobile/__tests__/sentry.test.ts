import * as kernel from '@kv/kernel';
import * as Sentry from '@sentry/react-native';
import { Platform } from 'react-native';

import { startReporting } from '../src/reporting';
import { safeEvent, sentryOptions, startSentry } from '../src/sentry';
import { countStoriesWith, storyAnswered } from '../src/stories';

jest.mock('@sentry/react-native', () => {
  const real = jest.requireActual<typeof Sentry>('@sentry/react-native');
  return { ...real, init: jest.fn() };
});

jest.mock('expo-constants', () => ({
  __esModule: true,
  default: { expoConfig: { version: '0.1.0', extra: { variant: 'production' } } },
}));

const { init: realInit } = jest.requireActual<typeof Sentry>('@sentry/react-native');
const init = jest.mocked(Sentry.init);
const DSN = 'https://abc123@o1.ingest.us.sentry.io/2';
const flush = () => Sentry.getClient()?.flush(1000);

/** The real SDK, sending into a list instead of the network. */
function startCollecting() {
  const sent: string[] = [];
  init.mockImplementation((options) =>
    realInit({
      ...options,
      transport: () => ({
        send: (envelope) => {
          sent.push(JSON.stringify(envelope));
          return Promise.resolve({});
        },
        flush: () => Promise.resolve(true),
      }),
    }),
  );
  return sent;
}

// The SDK starts timers it never stops, which would keep Jest open.
let timers: jest.SpyInstance;
beforeEach(() => {
  timers = jest.spyOn(global, 'setInterval');
});

afterEach(async () => {
  for (const { value } of timers.mock.results) clearInterval(value);
  timers.mockRestore();
  await Sentry.getClient()?.close();
  init.mockReset();
  countStoriesWith(null);
  delete process.env.EXPO_PUBLIC_SENTRY_DSN;
});

describe('Sentry', () => {
  test('is not started without a DSN, or in local development', () => {
    startReporting(false);
    process.env.EXPO_PUBLIC_SENTRY_DSN = DSN;
    startReporting(true);
    expect(init).not.toHaveBeenCalled();
    startReporting(false);
    expect(init).toHaveBeenCalledWith(expect.objectContaining({ dsn: DSN, environment: 'prod' }));
  });

  test('is not started in the web app, which would load it', () => {
    process.env.EXPO_PUBLIC_SENTRY_DSN = DSN;
    const os = jest.replaceProperty(Platform, 'OS', 'web');
    startReporting(false);
    os.restore();
    expect(init).not.toHaveBeenCalled();
  });

  test('a failure to start does not stop the app', () => {
    process.env.EXPO_PUBLIC_SENTRY_DSN = DSN;
    init.mockImplementation(() => {
      throw new Error('no native module');
    });
    expect(() => startReporting(false)).not.toThrow();
    expect(init).toHaveBeenCalled();
  });

  test('has every option that sends more than an error turned off', () => {
    const options = sentryOptions(DSN, 'prod');
    expect(options).toMatchObject({
      sendDefaultPii: false,
      maxBreadcrumbs: 0,
      attachScreenshot: false,
      attachViewHierarchy: false,
      enableCaptureFailedRequests: false,
    });
    expect(options.beforeBreadcrumb?.({ message: 'x' })).toBeNull();
    // Traces are on: traces.test.tsx says what is in them.
    for (const off of ['replaysSessionSampleRate', 'replaysOnErrorSampleRate']) {
      expect(options).not.toHaveProperty(off);
    }
  });

  test('sends the error, its stack and our tags, and nothing the SDK gathered', async () => {
    const sent = startCollecting();
    const provider = startSentry(DSN, 'dev');
    Sentry.addBreadcrumb({ message: 'breadcrumb-text', data: { url: 'https://x/secret-path' } });
    Sentry.setUser({ id: 'install-1', email: 'member-mail', username: 'member-name' });
    Sentry.setExtra('extra', 'extra-text');
    Sentry.setTag('other', 'tag-text');
    Sentry.setContext('profile', { bio: 'context-text' });

    const error = kernel.scrubError(new TypeError('Failed for ann@example.com'));
    provider.capture(
      error,
      { route: '/post/[id]', module: 'app', code: 'render_error' },
      {
        release: '1',
        environment: 'development',
      },
    );
    await flush();

    expect(sent).toHaveLength(1);
    const event = JSON.parse(sent[0]!)[1][0][1];
    expect(event).toMatchObject({
      environment: 'dev',
      exception: { values: [{ type: 'TypeError', value: 'Failed for [email]' }] },
      tags: { route: '/post/[id]', module: 'app', code: 'render_error' },
      user: { id: 'install-1' },
    });
    expect(event.exception.values[0].stacktrace.frames.length).toBeGreaterThan(0);
    for (const kept of ['ann@', 'breadcrumb', 'secret-path', 'member-', '-text']) {
      expect(sent[0]).not.toContain(kept);
    }
  });

  test('scrubs an error the SDK caught by itself', async () => {
    const sent = startCollecting();
    startSentry(DSN, 'dev');
    Sentry.captureException(new Error('GET https://x/y?token=abcdef&z=1 for ann@example.com'));
    await flush();
    expect(sent[0]).toContain('token=[token]');
    expect(sent[0]).not.toMatch(/abcdef|ann@/);
  });

  test('sends only the type of a thrown value that is not an Error', async () => {
    const sent = startCollecting();
    startSentry(DSN, 'dev');
    Sentry.setExtra('extra', 'private');
    for (const thrown of ['private post text', { note: 'private post text' }, null]) {
      Sentry.captureException(thrown);
    }
    await flush();
    expect(sent).toHaveLength(3);
    expect(sent[0]).toContain('Thrown value of type string');
    expect(sent[1]).toContain('Thrown value of type object');
    expect(sent.join()).not.toContain('private');
  });

  test('leaves out the text of a cause or message that is not from an Error', async () => {
    const sent = startCollecting();
    startSentry(DSN, 'dev');
    Sentry.captureException(new Error('outer', { cause: 'private post text' }));
    const odd = new Error('x');
    odd.message = { note: 'private post text' } as unknown as string;
    Sentry.captureException(odd);
    await flush();
    expect(sent).toHaveLength(2);
    expect(sent[0]).toContain('outer');
    expect(sent.join()).not.toContain('private');
  });

  test('sends nothing when an event cannot be made safe', () => {
    const event = {
      type: undefined,
      get message(): string {
        throw new Error('unreadable');
      },
    };
    expect(sentryOptions(DSN, 'dev').beforeSend?.(event, {})).toBeNull();
  });

  test('scrubs a message sent without an error', () => {
    const event = safeEvent({ type: undefined, message: 'Mail to ann@example.com' });
    expect(event.message).toBe('Mail to [email]');
  });

  test('counts a story with its own words, and nothing about the phone or who has it', async () => {
    const sent = startCollecting();
    process.env.EXPO_PUBLIC_SENTRY_DSN = DSN;
    startReporting(false);
    Sentry.setUser({ id: 'install-1', email: 'member-mail', username: 'member-name' });
    Sentry.metrics.count('other', 1);
    const answer = { call: 'create_post', ms: 420, args: { body: 'post-text' } };
    storyAnswered({ ...answer, code: null, value: 'post-id' });
    storyAnswered({ ...answer, code: 'timeout' });
    await flush();

    expect(sent).toHaveLength(1);
    const { items } = JSON.parse(sent[0]!)[1][0][1];
    const words = (item: { attributes: Record<string, { value: string }> }) =>
      Object.fromEntries(Object.entries(item.attributes).map(([key, { value }]) => [key, value]));
    const every = {
      story: 'post',
      source: 'member',
      system: Platform.OS,
      version: '0.1.0',
      'sentry.environment': 'prod',
      'sentry.timestamp.sequence': expect.any(Number),
    };
    const seen = items.map((item: never) => {
      const { name, type, unit, value } = item as Record<string, unknown>;
      return { name, type, unit, value, words: words(item) };
    });
    expect(seen).toEqual([
      {
        name: 'story',
        type: 'counter',
        value: 1,
        words: { ...every, outcome: 'worked', code: 'none' },
      },
      { name: 'story.time', type: 'distribution', unit: 'millisecond', value: 420, words: every },
      {
        name: 'story',
        type: 'counter',
        value: 1,
        words: { ...every, outcome: 'failed', code: 'timeout' },
      },
    ]);
    // Two tries can't be told to come from one phone.
    expect(items[2].trace_id).not.toBe(items[0].trace_id);
    expect(sent[0]).not.toMatch(/install-1|member-|post-text|post-id/);
  });

  test("drops the device's own name, and keeps its model", () => {
    const event = safeEvent({
      type: undefined,
      contexts: { device: { name: "Ann's phone", model: 'Pixel 9' }, os: { name: 'Android' } },
    });
    expect(event.contexts).toEqual({ device: { model: 'Pixel 9' }, os: { name: 'Android' } });
  });
});
