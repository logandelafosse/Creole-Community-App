import { ok, type Client } from '@kv/kernel';

import * as web from '../push.web';

// Web has no push (K71, ADR 0012): the web file is picked by the bundler on
// web, has the same API as the phone file, and never asks or stores anything.
jest.mock('expo-notifications', () => ({}));
const phone = jest.requireActual<typeof import('../push')>('../push');

test('the web file has the same exports as the phone file', () => {
  expect(Object.keys(web).sort()).toEqual(Object.keys(phone).sort());
});

test('registering and removing do nothing on web', async () => {
  const rpc = jest.fn();
  const client = { rpc } as unknown as Client;
  const ask = { asked: jest.fn(async () => false), remember: jest.fn(async () => undefined) };
  expect(await web.registerDevice(client, 'eas-project', ask)).toEqual(ok('unsupported'));
  expect(await web.unregisterDevice(client, 'eas-project')).toEqual(ok(null));
  expect(rpc).not.toHaveBeenCalled();
  expect(ask.asked).not.toHaveBeenCalled();
  expect(ask.remember).not.toHaveBeenCalled();
});
