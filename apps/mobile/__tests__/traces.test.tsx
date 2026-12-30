import fs from 'node:fs';
import path from 'node:path';

import { report } from '@kv/kernel';
import { inExpoGo } from '@kv/kernel/native';
import * as Sentry from '@sentry/react-native';
import { router, Slot } from 'expo-router';
import { act, renderRouter } from 'expo-router/testing-library';
import { useEffect } from 'react';
import { AppState, Platform } from 'react-native';

import { startReporting } from '../src/reporting';
import { ScreenTimer } from '../src/ScreenTimer';
import {
  MAX_TRACES,
  rateFor,
  requestName,
  safeTransaction,
  screenName,
  traceOptions,
  traceScreen,
  traceStart,
} from '../src/traces';

jest.mock('@sentry/react-native', () => {
  const real = jest.requireActual<typeof Sentry>('@sentry/react-native');
  return { ...real, init: jest.fn() };
});

jest.mock('expo-constants', () => ({
  __esModule: true,
  default: { expoConfig: { version: '0.1.0', extra: { variant: 'development' } } },
}));

jest.mock('@kv/kernel/native', () => ({
  ...jest.requireActual('@kv/kernel/native'),
  inExpoGo: jest.fn(() => false),
}));

const { init: realInit } = jest.requireActual<typeof Sentry>('@sentry/react-native');
const SERVER = 'https://abcdefgh.supabase.co';
const ID = '0b4c8a52-7f0e-4d6b-9a53-1f2e3d4c5b6a';

type Options = Sentry.ReactNativeOptions;
type Event = Parameters<NonNullable<Options['beforeSendTransaction']>>[0];

const env = { ...process.env };
beforeEach(() => {
  process.env.EXPO_PUBLIC_SUPABASE_URL = SERVER;
  process.env.EXPO_PUBLIC_SENTRY_DSN = 'https://abc123@o1.ingest.us.sentry.io/2';
});
afterEach(() => {
  process.env = { ...env };
  jest.mocked(inExpoGo).mockReturnValue(false);
});

describe('one screen after another', () => {
  const fetchBefore = globalThis.fetch;
  const sent: string[] = [];
  const reached: { url: string; headers: Headers }[] = [];

  beforeAll(async () => {
    process.env.EXPO_PUBLIC_SUPABASE_URL = SERVER;
    process.env.EXPO_PUBLIC_SENTRY_DSN = 'https://abc123@o1.ingest.us.sentry.io/2';
    let openGate = () => {};
    // Expo's own fetch, as the kit knows it on a phone.
    const answer = (input: unknown, init?: RequestInit) => {
      reached.push({ url: String(input), headers: new Headers(init?.headers) });
      return new Promise<Response>((done) => {
        const respond = () => done(new Response('{"name":"answer-text"}', { status: 200 }));
        if (String(input).endsWith('get_gate')) openGate = respond;
        else respond();
      });
    };
    globalThis.fetch = Object.assign(answer, { [Symbol.for('expo.builtin')]: true }) as never;
    jest.useFakeTimers();
    // The real kit, sending into a list instead of the network.
    jest.mocked(Sentry.init).mockImplementation((options) =>
      realInit({
        ...options,
        // The kit's own promise waits on a timer, which here is the false clock.
        patchGlobalPromise: false,
        // This one it leaves out where there is no phone.
        integrations: (all) => [
          ...(options.integrations as (kit: typeof all) => typeof all)(all),
          Sentry.appStartIntegration(),
        ],
        transport: () => ({
          send: (envelope) => {
            sent.push(JSON.stringify(envelope));
            return Promise.resolve({});
          },
          flush: () => Promise.resolve(true),
        }),
      }),
    );
    // What a phone says of its own part of the start.
    const began = Date.now() - 1000;
    const { NATIVE } = jest.requireActual('@sentry/react-native/dist/js/wrapper');
    jest.spyOn(NATIVE, 'fetchNativeAppStart').mockResolvedValue({
      type: 'cold',
      has_fetched: false,
      app_start_timestamp_ms: began,
      spans: [
        {
          description: 'native-text',
          start_timestamp_ms: began,
          end_timestamp_ms: began + 100,
        },
      ],
    });
    startReporting(false);
    Sentry.setUser({ id: 'install-1', email: 'member-mail', username: 'member-name' });
    Sentry.setTag('other', 'tag-text');
    Sentry.setContext('profile', { bio: 'context-text' });

    function Layout() {
      return (
        <>
          <ScreenTimer />
          <Slot />
        </>
      );
    }
    function Home() {
      useEffect(() => void fetch(`${SERVER}/rest/v1/rpc/get_timeline`, { method: 'POST' }), []);
      return null;
    }
    function Post() {
      useEffect(() => {
        const init = {
          method: 'POST',
          body: 'post-text',
          headers: { authorization: 'Bearer tok' },
        };
        for (const [address, how] of [
          [`${SERVER}/rest/v1/rpc/get_post`, init],
          [`${SERVER}/rest/v1/actors?id=eq.${ID}&name=ilike.zydeco`, undefined],
          [`${SERVER}/storage/v1/object/posts/${ID}/a.jpg?token=tok`, undefined],
          [`${SERVER}/functions/v1/unfurl-link`, init],
          ['https://annsblog.example/zydeco?u=ann@example.com', undefined],
        ] as const) {
          void fetch(address, how);
        }
      }, []);
      return null;
    }
    // The gate asks before anything is drawn, and the first screen waits for more than a second.
    void fetch(`${SERVER}/rest/v1/rpc/get_gate`, { method: 'POST' });
    await jest.advanceTimersByTimeAsync(1500);
    // Starts Jest's false clock, which everything below waits with.
    await renderRouter({
      _layout: Layout,
      index: Home,
      about: () => null,
      '(app)/post/[id]': Post,
    });
    openGate();
    await act(() => jest.advanceTimersByTimeAsync(3000));
    await act(async () => router.push(`/post/${ID}?q=zydeco`));
    await act(() => jest.advanceTimersByTimeAsync(3000));
    await act(async () => router.push('/post/2'));
    await act(() => jest.advanceTimersByTimeAsync(3000));
    void Sentry.getClient()?.flush(1000);
    await jest.advanceTimersByTimeAsync(2000);
  });

  afterAll(async () => {
    void Sentry.getClient()?.close();
    await jest.advanceTimersByTimeAsync(2000);
    globalThis.fetch = fetchBefore;
  });

  const traces = () =>
    sent
      .map((line) => JSON.parse(line))
      .filter(([, items]) => items[0][0].type === 'transaction')
      .map(([head, items]) => ({ head, event: items[0][1] }));

  test('is a trace each, under the pattern of its route, if it asked for anything', () => {
    expect(traces().map(({ event }) => event.transaction)).toEqual([
      '/',
      '/post/[id]',
      '/post/[id]',
    ]);
    const [first, second] = traces().map(({ event }) => event.contexts.trace.trace_id);
    expect(first).not.toBe(second);
  });

  test('the first has the start of the app, up to its screen, and what was asked before it', () => {
    const { event } = traces()[0]!;
    expect(event.contexts.trace.op).toBe('ui.load');
    // A second in the phone's own code, and one and a half of ours.
    expect(event.measurements.app_start_cold.value / 100).toBeCloseTo(25, 0);
    expect(
      event.spans.map(({ description }: { description: string }) => description).sort(),
    ).toEqual(['app start', 'rpc get_gate', 'rpc get_timeline']);
    expect(event.start_timestamp).toBeLessThan(event.spans[0].timestamp);
  });

  test('tells Sentry not to look up where it came from', () => {
    for (const { event } of traces()) expect(event.sdk.settings).toEqual({ infer_ip: 'never' });
  });

  test('is all that is timed: the kit adds nothing of its own', () => {
    expect(Sentry.getClient()?.getIntegrationByName('ExpoRouter')).toBeUndefined();
    expect(traceOptions('dev')).toMatchObject({
      enableStallTracking: false,
      enableUserInteractionTracing: false,
    });
  });

  test('has every request the screen made, under our own words', () => {
    const { event } = traces()[1]!;
    const { trace_id, span_id } = event.contexts.trace;
    const span = {
      trace_id,
      parent_span_id: span_id,
      span_id: expect.stringMatching(/^[0-9a-f]{16}$/),
      start_timestamp: expect.any(Number),
      timestamp: expect.any(Number),
      op: 'http.client',
      status: 'ok',
    };
    const get = { 'http.method': 'GET', 'http.response.status_code': 200 };
    const post = { 'http.method': 'POST', 'http.response.status_code': 200 };
    expect(event.spans).toEqual([
      { ...span, description: 'rpc get_post', data: post },
      { ...span, description: 'view', data: get },
      { ...span, description: 'storage object', data: get },
      { ...span, description: 'function unfurl-link', data: post },
      { ...span, description: 'other site', data: get },
    ]);
  });

  test('says nothing about who, which phone, or what was opened, asked for or written', () => {
    for (const { head, event } of traces()) {
      // Sentry's kit would put more in both places.
      expect(Object.keys(head).sort()).toEqual(['event_id', 'sdk', 'sent_at']);
      expect(Object.keys(event).sort()).toEqual(
        [
          'type',
          'event_id',
          'platform',
          'environment',
          'sdk',
          'transaction',
          'transaction_info',
          'start_timestamp',
          'timestamp',
          'contexts',
          'measurements',
          'spans',
        ].sort(),
      );
      expect(event.environment).toBe('dev');
    }
    const all = sent.join('\n');
    for (const kept of [
      ID,
      'zydeco',
      'ann',
      'supabase.co',
      'tok"',
      'token',
      'install-1',
      'member-',
      '-text',
    ]) {
      expect(all).not.toContain(kept);
    }
  });

  test('tells our own functions which trace a request belongs to, and nobody else', () => {
    const { trace_id } = traces()[1]!.event.contexts.trace;
    const told = reached.filter(({ headers }) => headers.has('sentry-trace'));
    expect(reached).toHaveLength(12);
    expect(told.map(({ url }) => url)).toEqual(Array(2).fill(`${SERVER}/functions/v1/unfurl-link`));
    expect(told[0]!.headers.get('sentry-trace')).toMatch(
      new RegExp(`^${trace_id}-[0-9a-f]{16}-1$`),
    );
    expect(told[0]!.headers.get('baggage')).toMatch(/(^|,)sentry-sample_rate=1(,|$)/);
    expect(told[0]!.headers.get('baggage')).not.toContain(ID);
    expect(told[0]!.headers.get('authorization')).toBe('Bearer tok');
  });
});

describe('our words', () => {
  test.each([
    ['rest/v1/rpc/create_post', 'POST', 'rpc create_post'],
    ['functions/v1/send-feedback', 'POST', 'function send-feedback'],
    ['auth/v1/token?grant_type=refresh_token', 'POST', 'auth token'],
    [`auth/v1/${ID}`, 'POST', 'server'],
    [`storage/v1/object/sign/posts/${ID}/a.jpg`, 'POST', 'storage object'],
    [`rest/v1/actors?id=eq.${ID}`, 'GET', 'view'],
    [`rest/v1/rpc/${ID}`, 'POST', 'view'],
    // A link that a member posted can look like this.
    ['rest/v1/rpc/ann_is_sick', 'GET', 'view'],
    ['functions/v1/ann-is-sick', 'GET', 'server'],
    ['annsblog', 'GET', 'server'],
  ])('%s by %s is %s', (address, method, word) => {
    expect(requestName(`${SERVER}/${address}`, method)).toBe(word);
  });

  test('any other address is another site', () => {
    for (const address of [`${SERVER}.annsblog.example/x`, 'https://annsblog.example', '', 'x y']) {
      expect(requestName(address, 'POST')).toBe('other site');
    }
    delete process.env.EXPO_PUBLIC_SUPABASE_URL;
    expect(requestName(`${SERVER}/rest/v1/rpc/create_post`, 'POST')).toBe('other site');
  });

  test('every screen of the app has its pattern', () => {
    const app = path.join(__dirname, '..', 'app');
    const files = (fs.readdirSync(app, { recursive: true }) as string[])
      .filter((file) => file.endsWith('.tsx') && !/(^|\/)[_+]/.test(file))
      .map((file) => file.replace(/\.tsx$/, ''));
    expect(files.length).toBeGreaterThan(50);
    for (const file of files) {
      expect(screenName(file)).toBe(`/${file.replace(/\([^)]*\)\//g, '')}`);
    }
  });

  test('a filled-in address is not a pattern', () => {
    for (const name of [
      `/post/${ID}`,
      '/post/Ann',
      '/find?q=zydeco',
      'Route Change',
      undefined,
      7,
    ]) {
      expect(screenName(name)).toBe('other');
    }
  });
});

const trace = { trace_id: 'a'.repeat(32), span_id: 'b'.repeat(16), op: 'navigation' };
const event = (more: object = {}) =>
  ({
    type: 'transaction',
    transaction: 'post/[id]',
    start_timestamp: 1,
    timestamp: 2,
    contexts: { trace },
    spans: [{ op: 'http.client', data: {} }],
    ...more,
  }) as unknown as Event;

describe('what the kit gathered', () => {
  test('of the start of the app, the time stays, and no word of the kit', () => {
    const times = { span_id: 'c'.repeat(16), start_timestamp: 1, timestamp: 1.5 };
    const safe = safeTransaction(
      event({
        user: { id: 'install-1' },
        tags: { a: 'tag-text' },
        contexts: {
          trace: {
            ...trace,
            op: 'ui.load',
            status: 'ok',
            data: { 'route.key': 'key-text', 'deeplink.url': 'x', 'sentry.sample_rate': 0.1 },
          },
          device: { model: 'Pixel 9' },
          os: { name: 'Android', version: '16' },
        },
        measurements: {
          app_start_cold: { value: 900, unit: 'words' },
          'turbo_modules.call_count': { value: 3, unit: 'none' },
          frames_slow: { value: 'words', unit: 'none' },
        },
        spans: [
          {
            ...times,
            op: 'app.start.cold',
            parent_span_id: trace.span_id,
            description: 'words',
            status: 'words',
            data: { a: 'words' },
          },
          // The kit gives a part of the start the same op.
          { ...times, op: 'app.start.cold', parent_span_id: 'd'.repeat(16), data: {} },
          { ...times, op: 'constructor', description: 'words', data: {} },
          { ...times, op: 'db', description: 'words', data: {} },
        ],
      }),
    );
    expect(safe).toMatchObject({
      transaction: '/post/[id]',
      contexts: {
        trace: { ...trace, op: 'ui.load', status: 'ok', data: { 'sentry.sample_rate': 0.1 } },
        os: { name: 'Android' },
      },
      measurements: { app_start_cold: { value: 900, unit: 'millisecond' } },
    });
    expect(safe?.spans?.map(({ description }) => description)).toEqual(['app start']);
    const text = JSON.stringify(safe);
    for (const kept of ['words', 'Pixel', '16', 'install', 'turbo', 'deeplink']) {
      expect(text).not.toContain(kept);
    }
  });

  test('is not sent when it is not a screen, or cannot be read', () => {
    const { beforeSendTransaction } = traceOptions('dev');
    expect(
      safeTransaction(event({ contexts: { trace: { ...trace, op: 'ui.action' } } })),
    ).toBeNull();
    expect(safeTransaction(event({ spans: [] }))).toBeNull();
    // The app's start can stand alone in the first one.
    const first = event({ spans: [], contexts: { trace: { ...trace, op: 'ui.load' } } });
    expect(safeTransaction(first)).not.toBeNull();
    const odd = event();
    Object.defineProperty(odd, 'spans', {
      get: () => {
        throw new Error('unreadable');
      },
    });
    expect(beforeSendTransaction?.(odd, {})).toBeNull();
  });

  test('is not sent when a later screen was given the start of the app', () => {
    // On live the first screen is often not the one in ten that is traced.
    const { beforeSendTransaction } = traceOptions('prod');
    const late = event({ contexts: { trace: { ...trace, op: 'ui.load' } } });
    expect(beforeSendTransaction?.(late, {})).toBeNull();
  });

  test('has no more than so many requests', () => {
    const spans = Array(100).fill({ op: 'http.client', data: {} });
    expect(safeTransaction(event({ spans }))?.spans).toHaveLength(60);
  });

  test('stops after so many in one use of the app', () => {
    const { beforeSendTransaction } = traceOptions('dev');
    for (let i = 0; i < MAX_TRACES; i++)
      expect(beforeSendTransaction?.(event(), {})).not.toBeNull();
    expect(beforeSendTransaction?.(event(), {})).toBeNull();
  });
});

describe('the first screen', () => {
  const state = AppState.currentState;
  const system = Platform.OS;
  let ended: number | undefined;
  const fake = (id: string) => ({
    spanContext: () => ({ spanId: id }),
    updateName: jest.fn(),
    end: jest.fn(),
  });
  let spans: ReturnType<typeof fake>[];
  let wait: ReturnType<typeof fake>;
  let open: jest.SpyInstance;
  let loaded: jest.SpyInstance;
  beforeEach(() => {
    ended = undefined;
    spans = [fake('1'.repeat(16)), fake('2'.repeat(16))];
    wait = fake('3'.repeat(16));
    let next = 0;
    open = jest
      .spyOn(Sentry, 'startIdleNavigationSpan')
      .mockImplementation(() => spans[next++] as never);
    jest.spyOn(Sentry, 'startInactiveSpan').mockImplementation(() => wait as never);
    jest.spyOn(Sentry, 'spanToJSON').mockImplementation(() => ({ timestamp: ended }) as never);
    loaded = jest.spyOn(Sentry, 'appLoaded').mockImplementation(() => undefined);
    AppState.currentState = 'active';
  });
  afterEach(() => {
    jest.restoreAllMocks();
    AppState.currentState = state;
    Platform.OS = system;
  });
  const sends = (id: string, op: string) =>
    traceOptions('dev').beforeSendTransaction?.(
      event({ contexts: { trace: { ...trace, op, span_id: id.repeat(16) } } }),
      {},
    ) !== null;

  test('goes on with the trace of the start, which waits for it', () => {
    traceStart();
    expect(wait.end).not.toHaveBeenCalled();
    expect(sends('1', 'navigation')).toBe(false);
    traceScreen('(auth)/welcome');
    expect(spans[0]!.updateName).toHaveBeenCalledWith('/welcome');
    expect(wait.end).toHaveBeenCalledTimes(1);
    expect(loaded).toHaveBeenCalledTimes(1);
    expect(open).toHaveBeenCalledTimes(1);
    expect(sends('1', 'ui.load')).toBe(true);
    traceScreen('find');
    expect(open).toHaveBeenLastCalledWith({ name: '/find' });
    expect(loaded).toHaveBeenCalledTimes(1);
    expect(sends('2', 'navigation')).toBe(true);
    expect(sends('2', 'ui.load')).toBe(false);
  });

  test('has a trace of its own when that of the start is over', () => {
    traceStart();
    ended = 1;
    traceScreen('welcome');
    expect(open).toHaveBeenLastCalledWith({ name: '/welcome' });
    expect(spans[0]!.updateName).not.toHaveBeenCalled();
  });

  test.each([
    ['ios', 'inactive'],
    ['ios', 'background'],
    ['android', 'background'],
  ] as const)('starts the first trace on %s when the app opens %s', (os, before) => {
    Platform.OS = os;
    AppState.currentState = before;
    traceStart();
    expect(open).not.toHaveBeenCalled();
    AppState.currentState = 'active';
    traceScreen('welcome');
    expect(open).toHaveBeenCalledWith({ name: '/welcome' });
    expect(loaded).toHaveBeenCalledTimes(1);
    expect(sends('1', 'ui.load')).toBe(true);
  });

  test('is no matter for the native code in Expo Go, which has none', () => {
    jest.mocked(inExpoGo).mockReturnValue(true);
    traceStart();
    traceScreen('welcome');
    expect(loaded).not.toHaveBeenCalled();
  });

  test('may fail: errors are still reported', () => {
    open.mockImplementation(() => {
      throw new Error('no trace');
    });
    jest.mocked(Sentry.init).mockImplementation(() => undefined);
    const caught = jest.spyOn(Sentry, 'captureException').mockReturnValue('');
    // By which reporting knows that it runs in Jest, where it is off.
    delete process.env.JEST_WORKER_ID;
    startReporting(false);
    report(new Error('broken'), { route: '/', module: 'app', code: 'x' });
    expect(caught).toHaveBeenCalled();
  });
});

test('one in ten is traced where members are, and everything on dev', () => {
  expect([rateFor('dev'), rateFor('prod'), rateFor('unknown')]).toEqual([1, 0.1, 0.1]);
});

test("Expo Go has none of the kit's native code, and is not asked for it", () => {
  const nativeParts = { enableNativeFramesTracking: true, enableAppStartTracking: true };
  expect(traceOptions('dev')).toMatchObject(nativeParts);
  jest.mocked(inExpoGo).mockReturnValue(true);
  expect(traceOptions('dev')).toMatchObject({
    enableNativeFramesTracking: false,
    enableAppStartTracking: false,
  });
});
