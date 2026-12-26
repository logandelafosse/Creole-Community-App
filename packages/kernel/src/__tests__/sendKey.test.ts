import { deferred } from '../../../../tools/jest/deferred';
import { err, isLostAnswer, ok, SendKey, type Result } from '../index';

const make = () => {
  let n = 0;
  return new SendKey(() => `k${++n}`);
};
const answer = (res: Result<string>) => jest.fn(async (_key: string) => res);

test.each([
  ['network', true],
  ['timeout', true],
  ['unknown', true],
  ['rate_limited', false],
  ['repeat_differs', false],
])('after %s the work may have been done: %s', (code, lost) => {
  expect(isLostAnswer(code)).toBe(lost);
});

test.each(['network', 'timeout', 'unknown'])(
  'the same content after %s goes with the same key, other content with a new one',
  async (code) => {
    const key = make();
    const send = answer(err(code));
    await key.send({ text: 'a' }, send);
    await key.send({ text: 'a' }, send);
    await key.send({ text: 'b' }, send);
    expect(send.mock.calls).toEqual([['k1'], ['k1'], ['k2']]);
  },
);

test.each([ok('id'), err('rate_limited'), err('repeat_differs')])(
  'an answer to the first try settles it: the same content again is a new send (%j)',
  async (res) => {
    const key = make();
    const send = answer(res);
    await expect(key.send('a', send)).resolves.toEqual(res);
    expect(key.unanswered).toBeNull();
    await key.send('a', send);
    expect(send.mock.calls).toEqual([['k1'], ['k2']]);
  },
);

test('once unanswered, only success or a refusal of the repeat itself settles it', async () => {
  const key = make();
  const sent: string[] = [];
  const send = (content: string, res: Result<string>) =>
    key.send(content, async (k) => {
      sent.push(k);
      return res;
    });
  // These refusals can come before the database looks at the key.
  for (const code of ['timeout', 'unauthenticated', 'retry', 'timeout', 'forbidden']) {
    await send('a', err(code));
    expect(key.unanswered).toEqual({ content: '"a"', key: 'k1' });
  }
  await send('a', ok('id'));
  expect(key.unanswered).toBeNull();
  expect(new Set(sent)).toEqual(new Set(['k1']));
  await send('a', err('timeout'));
  await send('a', err('repeat_differs'));
  await send('a', err('timeout'));
  // Other content, refused the first time it is sent: nothing of it was stored.
  await send('b', err('forbidden'));
  await send('b', ok('id'));
  expect(sent.slice(6)).toEqual(['k2', 'k2', 'k3', 'k4', 'k5']);
});

test('a key resumed from a saved draft counts as unanswered', async () => {
  const key = make();
  key.resume({ content: '"a"', key: 'kept' });
  const send = answer(err('unauthenticated'));
  await key.send('a', send);
  await key.send('a', send);
  expect(send.mock.calls).toEqual([['kept'], ['kept']]);
});

test('two at once share a key; a late answer to an old send leaves the newer one alone', async () => {
  const key = make();
  const first = deferred<Result<string>>();
  const keys: string[] = [];
  const slow = (k: string) => {
    keys.push(k);
    return first.promise;
  };
  const both = [key.send('a', slow), key.send('a', slow)];
  void key.send('b', (k) => {
    keys.push(k);
    return new Promise(() => undefined);
  });
  expect(keys).toEqual(['k1', 'k1', 'k2']);
  await first.resolve(ok('id'));
  await Promise.all(both);
  expect(key.unanswered).toEqual({ content: '"b"', key: 'k2' });
});

test('renew makes the next send a new one, also while one is out', async () => {
  const key = make();
  const first = deferred<Result<string>>();
  const sent = key.send('ok', () => first.promise);
  key.renew();
  await first.resolve(err('timeout'));
  await sent;
  const again = answer(ok('id'));
  await key.send('ok', again);
  expect(again).toHaveBeenCalledWith('k2');
});
