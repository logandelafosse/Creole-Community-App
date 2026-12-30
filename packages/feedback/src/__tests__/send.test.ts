import fs from 'node:fs';
import path from 'node:path';

import { err, ok, type Result } from '@kv/kernel';

import {
  afterSend,
  editFeedback,
  feedbackRequest,
  newFeedback,
  SEND_TIMEOUT_MS,
  sendFeedback,
  stateForCode,
  type WaitingItem,
} from '../index';
import { fakeClient, idMaker, memberEnv, visitorEnv } from './fakes';

/** A timer the test fires by hand. */
function manualTimer() {
  const t = {
    ms: 0,
    cancelled: false,
    fire: () => undefined as void,
    set: (fire: () => void, ms: number) => {
      t.fire = fire;
      t.ms = ms;
      return () => {
        t.cancelled = true;
      };
    },
  };
  return t;
}

const problem = (extra: Partial<WaitingItem> = {}): WaitingItem => ({
  ...newFeedback(
    { kind: 'problem', text: '  The feed is blank  ', area: 'home', crash: true },
    idMaker(),
  ),
  ...extra,
});

describe('stateForCode', () => {
  test.each([
    ['network', 'offline'],
    ['rate_limited', 'limit'],
    ['unauthenticated', 'signedOut'],
    ['timeout', 'retry'],
    ['busy', 'retry'],
    ['unknown', 'retry'],
    ['retry', 'retry'],
    ['not_configured', 'retry'],
    ['provider_unavailable', 'retry'],
    ['provider_config', 'retry'],
    ['invalid', 'invalid'],
    ['not_found', 'invalid'],
    ['forbidden', 'invalid'],
    ['personal_details', 'personal'],
    ['feedback_off', 'off'],
    ['some_new_code', 'retry'],
  ])('%s shows %s', (code, state) => {
    expect(stateForCode(code)).toBe(state);
  });
});

describe('sendFeedback', () => {
  it('calls send-feedback once with the request body and answers sent', async () => {
    const { client, invoke } = fakeClient(ok({ reference: '7KQ-4M2' }));
    const item = problem();
    await expect(sendFeedback(client, item, memberEnv)).resolves.toEqual({
      state: 'sent',
      reference: '7KQ-4M2',
      admitted: true,
    });
    expect(invoke).toHaveBeenCalledTimes(1);
    expect(invoke).toHaveBeenCalledWith('send-feedback', {
      idempotency_key: item.key,
      public_ok: true,
      signed_in: true,
      kind: 'problem',
      text: 'The feed is blank',
      detail: null,
      area: 'home',
      crash: true,
      app: {
        version: '1.0.0',
        build: '42',
        variant: 'prod',
        platform: 'android',
      },
      device: { browser: null, os: 'Android 15' },
      allow_email: false,
      reply_email: null,
      device_id: null,
      screenshots: [],
    });
  });

  test.each([
    // A lost answer may follow an admission: only the function's parse refusal is never admitted.
    ['network', 'offline', true],
    ['invalid', 'invalid', false],
    ['personal_details', 'personal', false],
    ['rate_limited', 'limit', true],
    ['unauthenticated', 'signedOut', true],
    ['busy', 'retry', true],
    ['timeout', 'retry', true],
    ['provider_unavailable', 'retry', true],
    ['not_found', 'invalid', true],
    ['feedback_off', 'off', true],
  ])('%s answers %s, admitted %s', async (code, state, admitted) => {
    const { client } = fakeClient(err(code));
    await expect(sendFeedback(client, problem(), memberEnv)).resolves.toEqual({ state, admitted });
  });

  it('not_found for an item with uploaded screenshots is a retry that uploads them again', async () => {
    // Media cleanup removes an upload never sent after a day: the server then
    // answers not_found, and the same media ids would fail every time.
    const { client } = fakeClient(err('not_found'));
    const item = problem({ screenshots: [{ uri: 'file:///a.jpg', mediaId: 'm-1' }] });
    await expect(sendFeedback(client, item, memberEnv)).resolves.toEqual({
      state: 'retry',
      admitted: true,
      reupload: true,
    });
  });

  it('an ok answer without a reference is a retry', async () => {
    const { client } = fakeClient(ok({}));
    await expect(sendFeedback(client, problem(), memberEnv)).resolves.toEqual({
      state: 'retry',
      admitted: true,
    });
  });

  it('a client that throws is a retry, never a crash', async () => {
    const { client, invoke } = fakeClient();
    invoke.mockRejectedValueOnce(new Error('boom'));
    await expect(sendFeedback(client, problem(), memberEnv)).resolves.toEqual({
      state: 'retry',
      admitted: true,
    });
  });

  it('a send that never answers is a retry after 25 s, and the late answer is ignored', async () => {
    const { client, invoke } = fakeClient();
    let answer: (v: Result<unknown>) => void = () => undefined;
    invoke.mockImplementationOnce(() => new Promise((resolve) => (answer = resolve)));
    const timer = manualTimer();
    const sending = sendFeedback(client, problem(), memberEnv, timer.set);
    expect(timer.ms).toBe(SEND_TIMEOUT_MS);
    expect(SEND_TIMEOUT_MS).toBe(25_000);
    timer.fire();
    await expect(sending).resolves.toEqual({ state: 'retry', admitted: true });
    answer(ok({ reference: 'LATE-111' }));
    await expect(sending).resolves.toEqual({ state: 'retry', admitted: true });
  });

  it('an answer in time stops the timer', async () => {
    const { client } = fakeClient();
    const timer = manualTimer();
    await expect(sendFeedback(client, problem(), memberEnv, timer.set)).resolves.toMatchObject({
      state: 'sent',
    });
    expect(timer.cancelled).toBe(true);
  });

  it('cleans the phone details to what the function takes', () => {
    const odd = (browser: string | null, os: string) =>
      feedbackRequest(problem(), { ...memberEnv, device: { browser, os } }).device;
    expect(odd(`Safari\n${'8'.repeat(70)}`, ' Android\u0000 15 ')).toEqual({
      browser: `Safari${'8'.repeat(54)}`,
      os: 'Android 15',
    });
    expect(odd('\u0007', 'Android 15')).toEqual({ browser: null, os: 'Android 15' });
    expect(odd('Safari 26', '   ')).toBeNull();
  });

  it('a visitor sends the device id and reply address, never the email switch', async () => {
    const { client, invoke } = fakeClient();
    const item = problem({ allowEmail: true, replyEmail: 'me@example.com', crash: false });
    await sendFeedback(client, item, visitorEnv);
    expect(invoke.mock.calls[0]?.[1]).toMatchObject({
      signed_in: false,
      allow_email: false,
      reply_email: 'me@example.com',
      device_id: visitorEnv.deviceId,
    });
  });

  it('a member never sends a reply address', async () => {
    const { client, invoke } = fakeClient();
    await sendFeedback(client, problem({ allowEmail: true, replyEmail: 'x@y.zz' }), memberEnv);
    expect(invoke.mock.calls[0]?.[1]).toMatchObject({ allow_email: true, reply_email: null });
  });

  it('an idea carries no phone, no crash mark, and its detail', async () => {
    const { client, invoke } = fakeClient();
    const idea = newFeedback(
      { kind: 'idea', text: 'Dark map', detail: ' Read at night ' },
      idMaker(),
    );
    await sendFeedback(client, idea, memberEnv);
    expect(invoke.mock.calls[0]?.[1]).toMatchObject({
      kind: 'idea',
      detail: 'Read at night',
      device: null,
      crash: false,
    });
  });

  it("a problem's detail is not sent; a blank detail is null", async () => {
    const body = feedbackRequest(problem({ detail: 'x' }), memberEnv);
    expect(body.detail).toBeNull();
    const idea = newFeedback({ kind: 'idea', text: 'x', detail: '   ' }, idMaker());
    expect(feedbackRequest(idea, memberEnv).detail).toBeNull();
  });

  it('sends uploaded screenshots by media id', async () => {
    const { client, invoke } = fakeClient();
    const item = problem({ screenshots: [{ uri: 'file:///a.jpg', mediaId: 'm-1' }] });
    await sendFeedback(client, item, memberEnv);
    expect(invoke.mock.calls[0]?.[1]).toMatchObject({ screenshots: ['m-1'] });
  });

  test.each([
    ['empty text', problem({ text: '   ' }), memberEnv],
    ['a screenshot not uploaded', problem({ screenshots: [{ uri: 'file:///a.jpg' }] }), memberEnv],
    ['a visitor with no device id', problem(), { ...visitorEnv, deviceId: null }],
    [
      'a visitor with a screenshot',
      problem({ screenshots: [{ uri: 'file:///a.jpg', mediaId: 'm' }] }),
      visitorEnv,
    ],
  ])('refuses %s without calling', async (_name, item, env) => {
    const { client, invoke } = fakeClient();
    await expect(sendFeedback(client, item, env)).resolves.toEqual({
      state: 'invalid',
      admitted: false,
    });
    expect(invoke).not.toHaveBeenCalled();
  });
});

describe('the idempotency key', () => {
  it('is the same on a retry', async () => {
    const { client, invoke } = fakeClient(err('timeout'));
    let item = problem();
    const first = await sendFeedback(client, item, memberEnv);
    item = afterSend(item, first);
    await sendFeedback(client, item, memberEnv);
    const keys = invoke.mock.calls.map((c) => c[1].idempotency_key);
    expect(keys).toEqual([item.key, item.key]);
  });

  it('is kept by an edit while the server never admitted the item', async () => {
    const { client } = fakeClient(err('invalid'));
    const makeId = idMaker();
    let item = newFeedback({ kind: 'problem', text: 'a' }, makeId);
    item = afterSend(item, await sendFeedback(client, item, memberEnv));
    expect(item.admitted).toBe(false);
    const edited = editFeedback(item, { text: 'b' }, makeId);
    expect(edited.key).toBe(item.key);
    expect(edited.id).toBe(item.id);
  });

  it('is new after an edit that follows a lost answer', async () => {
    // The server may have admitted it: the old key would answer with the old text.
    const { client } = fakeClient(err('network'));
    const makeId = idMaker();
    let item = newFeedback({ kind: 'problem', text: 'a' }, makeId);
    item = afterSend(item, await sendFeedback(client, item, memberEnv));
    expect(item.admitted).toBe(true);
    expect(editFeedback(item, { text: 'b' }, makeId).key).not.toBe(item.key);
  });

  it('is new after an edit of an item the server admitted', async () => {
    const { client, invoke } = fakeClient(err('provider_unavailable'));
    const makeId = idMaker();
    let item = newFeedback({ kind: 'problem', text: 'a' }, makeId);
    item = afterSend(item, await sendFeedback(client, item, memberEnv));
    expect(item.admitted).toBe(true);
    const edited = editFeedback(item, { text: 'b' }, makeId);
    expect(edited.key).not.toBe(item.key);
    expect(edited.id).toBe(item.id);
    expect(edited.admitted).toBe(false);
    await sendFeedback(client, edited, memberEnv);
    expect(invoke.mock.calls[1]?.[1].idempotency_key).toBe(edited.key);
  });

  it('is made by the injected id maker, once per item', () => {
    const makeId = jest.fn(idMaker());
    const item = newFeedback({ kind: 'idea', text: 'x' }, makeId);
    expect(makeId).toHaveBeenCalledTimes(2);
    expect(item.key).not.toBe(item.id);
  });
});

test('nothing in the package invokes a function except sendFeedback', () => {
  const src = path.join(__dirname, '..');
  const files = fs.readdirSync(src).filter((f) => /\.tsx?$/.test(f));
  const callers = files.filter((f) =>
    /\.invoke\s*[<(]/.test(fs.readFileSync(path.join(src, f), 'utf8')),
  );
  expect(callers).toEqual(['send.ts']);
  const send = fs.readFileSync(path.join(src, 'send.ts'), 'utf8');
  expect(send.match(/\.invoke\s*[<(]/g)).toHaveLength(1);
  // And the call sits inside sendFeedback.
  const body = send.slice(send.indexOf('export async function sendFeedback'));
  expect(body).toMatch(/\.invoke\s*[<(]/);
});
