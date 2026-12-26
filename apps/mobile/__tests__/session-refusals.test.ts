import { getClient } from '@/session';

import { watchRefusals } from '@/gate/refusals';

test("the app's client reports a call refused for the account's standing to the gate", async () => {
  process.env.EXPO_PUBLIC_SUPABASE_URL = 'https://project.example.test';
  process.env.EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY = 'key';
  jest.spyOn(globalThis, 'fetch').mockImplementation(
    async () =>
      new Response(JSON.stringify({ code: 'P0001', message: 'kv:rules_not_accepted' }), {
        status: 400,
      }),
  );
  const refused = jest.fn();
  const stop = watchRefusals(refused);
  const client = getClient();
  await client?.rpc('get_gate', {});
  expect(refused.mock.calls).toEqual([['rules_not_accepted']]);
  stop();
  await client?.rpc('get_gate', {});
  expect(refused).toHaveBeenCalledTimes(1);
  await client?.auth.stopAutoRefresh();
});
