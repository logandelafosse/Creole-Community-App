import { err, ok, type Client } from '@kv/kernel';

import { acceptRules, getRules, publishRules } from '../index';

function clientReturning(value: unknown) {
  const rpc = jest.fn(async () => value);
  return { client: { rpc, view: jest.fn() } as unknown as Client, rpc };
}

describe('getRules', () => {
  it('shapes the current version', async () => {
    const { client, rpc } = clientReturning(
      ok([{ version: 3, body: 'Body', body_lang: 'en', accepted: true }]),
    );
    await expect(getRules(client, 'fr')).resolves.toEqual(
      ok({ version: 3, body: 'Body', bodyLang: 'en', accepted: true }),
    );
    expect(rpc).toHaveBeenCalledWith('get_rules', { lang: 'fr' });
  });

  it('is not_found when nothing is published', async () => {
    const { client } = clientReturning(ok([]));
    await expect(getRules(client, 'en')).resolves.toEqual(err('not_found'));
  });
});

describe('acceptRules', () => {
  it('returns the new state', async () => {
    const { client, rpc } = clientReturning(ok('active'));
    await expect(acceptRules(client, 2)).resolves.toEqual(ok('active'));
    expect(rpc).toHaveBeenCalledWith('accept_rules', { version: 2 });
  });

  it('passes on rules_outdated', async () => {
    const { client } = clientReturning(err('rules_outdated'));
    await expect(acceptRules(client, 1)).resolves.toEqual(err('rules_outdated'));
  });
});

describe('publishRules', () => {
  it('sends only the bodies given', async () => {
    const { client, rpc } = clientReturning(ok(2));
    await expect(publishRules(client, { en: 'English body' })).resolves.toEqual(ok(2));
    expect(rpc).toHaveBeenCalledWith('publish_rules', { body_en: 'English body' });
    await publishRules(client, { en: 'English body', fr: 'fr placeholder' });
    expect(rpc).toHaveBeenLastCalledWith('publish_rules', {
      body_en: 'English body',
      body_fr: 'fr placeholder',
    });
  });
});
