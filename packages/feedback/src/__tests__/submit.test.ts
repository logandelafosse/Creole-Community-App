import { err, ok } from '@kv/kernel';

import { createFeedbackStore, feedbackOwner, newFeedback, submitFeedback } from '../index';
import { fakeClient, idMaker, memberEnv, memoryStorage } from './fakes';

const item = () => newFeedback({ kind: 'problem', text: 'The feed is blank' }, idMaker());

test('saves the item, sends it once, and keeps only the reference once sent', async () => {
  const storage = memoryStorage();
  const store = createFeedbackStore(storage);
  const { client, invoke } = fakeClient(ok({ reference: '7KQ-4M2' }));
  const saved: string[] = [];
  invoke.mockImplementationOnce(async () => {
    // The item is on the phone before the request goes out.
    saved.push(...(await store.list('a1')).map((i) => i.state));
    return ok({ reference: '7KQ-4M2' });
  });
  const outcome = await submitFeedback(client, store, feedbackOwner('a1'), item(), memberEnv);
  expect(outcome).toEqual({ state: 'sent', reference: '7KQ-4M2', admitted: true });
  expect(saved).toEqual(['waiting']);
  expect(invoke).toHaveBeenCalledTimes(1);
  const [kept] = await store.list('a1');
  expect(kept).toMatchObject({ state: 'sent', reference: '7KQ-4M2' });
  expect(JSON.stringify([...storage.data.values()])).not.toContain('The feed is blank');
});

test.each([
  ['network', 'offline'],
  ['rate_limited', 'limit'],
  ['unauthenticated', 'session'],
  ['timeout', 'later'],
])('a send that ends with %s keeps the item waiting (%s)', async (code, why) => {
  const store = createFeedbackStore(memoryStorage());
  const { client } = fakeClient(err(code));
  await submitFeedback(client, store, feedbackOwner('a1'), item(), memberEnv);
  expect(await store.list('a1')).toEqual([
    expect.objectContaining({ state: 'waiting', savedWhy: why, text: 'The feed is blank' }),
  ]);
});
