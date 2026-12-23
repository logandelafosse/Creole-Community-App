import fs from 'node:fs';
import path from 'node:path';

import { err, ok } from '@kv/kernel';

import {
  AREAS,
  charsLeft,
  DEVICE_ID_KEY,
  feedbackRequest,
  getDeviceId,
  getFeedbackQuota,
  getFeedbackSettings,
  newFeedback,
  validateFeedback,
} from '../index';
import { fakeClient, idMaker, memberEnv, memoryStorage } from './fakes';

const settings = { maxTextChars: 10 };

describe('validateFeedback', () => {
  it('needs text after trimming', () => {
    expect(validateFeedback({ kind: 'problem', text: '   ' }, settings)).toEqual([
      { field: 'text', code: 'required' },
    ]);
    expect(validateFeedback({ kind: 'problem', text: ' ok ' }, settings)).toEqual([]);
  });

  it('counts characters, not UTF-16 units, after trimming', () => {
    expect(validateFeedback({ kind: 'problem', text: ` ${'é'.repeat(10)} ` }, settings)).toEqual(
      [],
    );
    expect(validateFeedback({ kind: 'problem', text: '😀'.repeat(10) }, settings)).toEqual([]);
    expect(validateFeedback({ kind: 'problem', text: 'x'.repeat(11) }, settings)).toEqual([
      { field: 'text', code: 'too_long' },
    ]);
    expect(charsLeft('😀😀', 10)).toBe(8);
    expect(charsLeft('x'.repeat(12), 10)).toBe(-2);
  });

  it("checks an idea's detail against the same limit", () => {
    expect(validateFeedback({ kind: 'idea', text: 'x', detail: 'y'.repeat(11) }, settings)).toEqual(
      [{ field: 'detail', code: 'too_long' }],
    );
  });

  it("refuses U+0000 in the text or an idea's detail, as the function does", () => {
    expect(validateFeedback({ kind: 'problem', text: 'a\u0000b' }, settings)).toEqual([
      { field: 'text', code: 'invalid' },
    ]);
    expect(validateFeedback({ kind: 'idea', text: 'x', detail: '\u0000' }, settings)).toEqual([
      { field: 'detail', code: 'invalid' },
    ]);
  });

  it('checks a reply address for shape only', () => {
    const draft = { kind: 'problem', text: 'x' } as const;
    expect(validateFeedback({ ...draft, replyEmail: 'me@example.com' }, settings)).toEqual([]);
    expect(validateFeedback({ ...draft, replyEmail: 'nope' }, settings)).toEqual([
      { field: 'replyEmail', code: 'invalid' },
    ]);
    expect(validateFeedback({ ...draft, replyEmail: '  ' }, settings)).toEqual([]);
  });
});

describe('newFeedback', () => {
  it('starts waiting, not admitted, with no crash mark on an idea', () => {
    const item = newFeedback({ kind: 'idea', text: 'x', crash: true }, idMaker());
    expect(item).toMatchObject({ state: 'waiting', admitted: false, crash: false, area: null });
  });

  it('keeps a web blob: screenshot while the page lives', () => {
    const item = newFeedback(
      { kind: 'problem', text: 'x', screenshots: [{ uri: 'blob:a' }, { uri: 'file:///b' }] },
      idMaker(),
    );
    expect(item.screenshots).toEqual([{ uri: 'blob:a' }, { uri: 'file:///b' }]);
  });

  it('sends an uploaded web blob: screenshot by its media id', () => {
    const item = newFeedback(
      {
        kind: 'problem',
        text: 'x',
        screenshots: [{ uri: 'blob:http://localhost/1', mediaId: 'm-1' }],
      },
      idMaker(),
    );
    expect(feedbackRequest(item, memberEnv).screenshots).toEqual(['m-1']);
  });
});

test('the area codes match the send-feedback function', () => {
  const handler = fs.readFileSync(
    path.resolve(__dirname, '../../../../supabase/functions/send-feedback/handler.ts'),
    'utf8',
  );
  const block = /export const AREAS = \{([^}]*)\}/.exec(handler)?.[1] ?? '';
  const codes = [...block.matchAll(/^\s*([a-z_]+):/gm)].map((m) => m[1]);
  expect([...AREAS]).toEqual(codes);
});

describe('getDeviceId', () => {
  it('makes an id once and keeps it', async () => {
    const storage = memoryStorage();
    const makeId = jest.fn(idMaker());
    const first = await getDeviceId(storage, makeId);
    expect(await getDeviceId(storage, makeId)).toBe(first);
    expect(makeId).toHaveBeenCalledTimes(1);
    expect(storage.data.get(DEVICE_ID_KEY)).toBe(first);
    expect(DEVICE_ID_KEY).toBe('kv.feedback.device');
  });

  it('reads back the id saved earlier', async () => {
    const storage = memoryStorage();
    storage.data.set(DEVICE_ID_KEY, '11111111-2222-4333-8444-555555555555');
    const makeId = jest.fn(idMaker());
    expect(await getDeviceId(storage, makeId)).toBe('11111111-2222-4333-8444-555555555555');
    expect(makeId).not.toHaveBeenCalled();
  });

  it('asked twice at once, makes one id', async () => {
    const storage = memoryStorage();
    const makeId = jest.fn(idMaker());
    const [a, b] = await Promise.all([getDeviceId(storage, makeId), getDeviceId(storage, makeId)]);
    expect(a).toBe(b);
    expect(makeId).toHaveBeenCalledTimes(1);
  });

  it('replaces a value that is not an id', async () => {
    const storage = memoryStorage();
    storage.data.set(DEVICE_ID_KEY, 'garbage');
    const id = await getDeviceId(storage, idMaker());
    expect(id).toMatch(/^[0-9a-f-]{36}$/);
    expect(storage.data.get(DEVICE_ID_KEY)).toBe(id);
  });

  it('still gives an id when storage fails', async () => {
    const storage = memoryStorage();
    storage.getItem = async () => {
      throw new Error('locked');
    };
    storage.setItem = async () => {
      throw new Error('locked');
    };
    await expect(getDeviceId(storage, idMaker())).resolves.toMatch(/^[0-9a-f-]{36}$/);
  });
});

describe('server reads', () => {
  it('reads the settings through api.feedback_settings', async () => {
    const { client, rpc, invoke } = fakeClient();
    rpc.mockResolvedValueOnce(
      ok([
        {
          enabled: true,
          visitor_enabled: false,
          attach_member_code: true,
          screenshots_enabled: true,
          max_text_chars: 2000,
          max_screenshots: 3,
          crash_exception: true,
        },
      ]),
    );
    await expect(getFeedbackSettings(client)).resolves.toEqual(
      ok({
        enabled: true,
        visitorEnabled: false,
        attachMemberCode: true,
        screenshotsEnabled: true,
        maxTextChars: 2000,
        maxScreenshots: 3,
        crashException: true,
      }),
    );
    expect(rpc).toHaveBeenCalledWith('feedback_settings', {});
    expect(invoke).not.toHaveBeenCalled();
  });

  it('reads the quota through api.feedback_quota and says when the limit is reached', async () => {
    const { client, rpc, invoke } = fakeClient();
    const row = { daily_limit: 5, used: 5, crash_left: 2, resets_at: '2026-12-24T06:00:00Z' };
    rpc.mockResolvedValueOnce(ok([row]));
    await expect(getFeedbackQuota(client)).resolves.toEqual(
      ok({ dailyLimit: 5, used: 5, crashLeft: 2, resetsAt: row.resets_at, atLimit: true }),
    );
    rpc.mockResolvedValueOnce(ok([{ ...row, used: 4 }]));
    await expect(getFeedbackQuota(client)).resolves.toMatchObject(ok({ atLimit: false }));
    expect(rpc).toHaveBeenCalledWith('feedback_quota', {});
    expect(invoke).not.toHaveBeenCalled();
  });

  it('passes errors through and treats no row as not found', async () => {
    const { client, rpc } = fakeClient();
    rpc.mockResolvedValueOnce(err('network'));
    await expect(getFeedbackSettings(client)).resolves.toEqual(err('network'));
    rpc.mockResolvedValueOnce(ok([]));
    await expect(getFeedbackQuota(client)).resolves.toEqual(err('not_found'));
  });
});

test('the entry point has no react-native import', () => {
  const src = path.join(__dirname, '..');
  for (const f of fs.readdirSync(src).filter((n) => /\.tsx?$/.test(n) && n !== 'native.ts')) {
    expect(fs.readFileSync(path.join(src, f), 'utf8')).not.toMatch(/from ['"]react-native/);
  }
});
