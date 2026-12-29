import type { Answered } from '@kv/kernel';

import { countStoriesWith, STORIES, storyAnswered, tryOf } from '../src/stories';

const answered = (call: string, code: string | null = null, more: Partial<Answered> = {}) =>
  tryOf({ call, code, ms: 5, ...more });
const home = { kind: 'everyone' };

afterEach(() => countStoriesWith(null));

describe('stories', () => {
  test('each end with one call, which counts whether it worked', () => {
    const calls = {
      verify: 'sign_in',
      token: 'sign_in',
      redeem_invite: 'join',
      get_timeline: 'home',
      create_post: 'post',
      register_media: 'photo',
      add_comment: 'comment',
      send: 'message',
      join: 'join_group',
      set_going: 'going',
      block: 'block',
      report: 'report',
      request_deletion: 'delete_account',
    };
    expect([...new Set(Object.values(calls))].sort()).toEqual([...STORIES].sort());
    for (const [call, story] of Object.entries(calls)) {
      const ended = { story, outcome: 'worked', code: 'none', ms: 5 };
      expect(answered(call, null, { args: home })).toEqual(ended);
    }
    expect(answered('get_profile')).toBeNull();
    expect(answered('toString')).toBeNull();
  });

  test('a fault failed, a rule refused, and a phone with no connection is not counted', () => {
    expect(answered('create_post', 'timeout')).toMatchObject({
      outcome: 'failed',
      code: 'timeout',
    });
    // An address the server doesn't have, such as an app newer than its database.
    expect(answered('create_post', 'not_found')?.outcome).toBe('failed');
    expect(answered('create_post', 'rate_limited')?.outcome).toBe('refused');
    expect(answered('verify', 'code_wrong')?.outcome).toBe('refused');
    expect(answered('create_post', 'network')).toBeNull();
  });

  test('a step before the last counts only when it ends the story', () => {
    expect(answered('upload')).toBeNull();
    expect(answered('upload', 'upload_failed')).toMatchObject({ story: 'photo' });
    expect(answered('otp')).toBeNull();
    expect(answered('otp', 'sign_in_failed')).toMatchObject({ story: 'sign_in' });
    // The project's own limit on mails: nobody can sign in.
    expect(answered('otp', 'rate_limited')?.outcome).toBe('failed');
  });

  test('Home is its first page, not an older one or another timeline', () => {
    expect(answered('get_timeline', null, { args: { kind: 'following' } })?.story).toBe('home');
    expect(answered('get_timeline', null, { args: { ...home, cursor: 'x' } })).toBeNull();
    expect(answered('get_timeline', null, { args: { kind: 'group', id: 'x' } })).toBeNull();
    expect(answered('get_timeline', 'timeout', { args: { kind: 'actor' } })).toBeNull();
  });

  test('taking back that one is going is not the story', () => {
    expect(answered('set_going', null, { args: { going: true } })?.story).toBe('going');
    expect(answered('set_going', null, { args: { going: false } })).toBeNull();
  });

  test('a code that is not a word of ours is not passed on', () => {
    expect(answered('create_post', 'Ann wrote this')?.code).toBe('other');
  });

  test("a photo's time starts with its files", () => {
    const count = jest.fn();
    countStoriesWith(count);
    const send = (path: string) =>
      storyAnswered({ call: 'upload', code: null, ms: 100, args: { path } });
    send('account/one/large.jpg');
    send('account/two/large.jpg');
    send('account/one/thumb.jpg');
    storyAnswered({ call: 'register_media', code: null, ms: 5, args: { media_id: 'one' } });
    expect(count.mock.calls).toEqual([[expect.objectContaining({ story: 'photo', ms: 205 })]]);
  });

  test('four photos that fail together are one failed try, and a later one is another', () => {
    const count = jest.fn();
    countStoriesWith(count);
    const now = jest.spyOn(Date, 'now').mockReturnValue(0);
    const fail = (code = 'timeout') => storyAnswered({ call: 'upload', code, ms: 5 });
    for (let i = 0; i < 4; i++) fail();
    expect(count).toHaveBeenCalledTimes(1);
    count.mockClear();
    fail('unknown');
    expect(count).toHaveBeenCalledTimes(1);
    now.mockReturnValue(10_000);
    fail('unknown');
    expect(count).toHaveBeenCalledTimes(2);
    now.mockRestore();
  });

  test('two messages sent one after the other are two', () => {
    const count = jest.fn();
    countStoriesWith(count);
    for (let i = 0; i < 2; i++) storyAnswered({ call: 'send', code: null, ms: 5 });
    expect(count).toHaveBeenCalledTimes(2);
  });

  test('a photo that failed leaves no time to the one sent after it', () => {
    const count = jest.fn();
    countStoriesWith(count);
    const args = { path: 'account/one/large.jpg' };
    storyAnswered({ call: 'upload', code: null, ms: 100, args });
    storyAnswered({ call: 'upload', code: 'network', ms: 100, args });
    storyAnswered({ call: 'register_media', code: null, ms: 5, args: { media_id: 'one' } });
    expect(count.mock.calls).toEqual([[expect.objectContaining({ ms: 5 })]]);
  });

  test('a join code that is refused comes back as an answer', () => {
    const value = [{ state: null, error: 'invite_expired' }];
    expect(answered('redeem_invite', null, { value })).toMatchObject({
      outcome: 'refused',
      code: 'invite_expired',
    });
    expect(answered('redeem_invite', null, { value: [{ state: 'active' }] })?.outcome).toBe(
      'worked',
    );
  });

  test('a counter that breaks does not reach the call', () => {
    const count = jest.fn(() => {
      throw new Error('no');
    });
    countStoriesWith(count);
    expect(() => storyAnswered({ call: 'block', code: null, ms: 5 })).not.toThrow();
    expect(count).toHaveBeenCalledTimes(1);
  });
});
