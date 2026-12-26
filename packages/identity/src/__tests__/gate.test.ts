import { err, ok, type Client, type Result } from '@kv/kernel';

import { communityDay, getGate, isAccessState, isParticipant, touchActiveDay } from '../index';

function fakeClient(result: Result<unknown>) {
  const rpc = jest.fn(async () => result);
  const client = { rpc, view: jest.fn(), auth: {} } as unknown as Client;
  return { client, rpc };
}

describe('identity gate client', () => {
  it('reads the caller gate', async () => {
    const { client, rpc } = fakeClient(
      ok([{ state: 'pending_rules', rules_version_due: 2, ui_language: 'lou' }]),
    );
    await expect(getGate(client)).resolves.toEqual(
      ok({ state: 'pending_rules', rulesVersionDue: 2, uiLanguage: 'lou' }),
    );
    expect(rpc).toHaveBeenCalledWith('get_gate', {});
  });

  it('reads a saved Spanish UI language', async () => {
    const { client } = fakeClient(
      ok([{ state: 'active', rules_version_due: null, ui_language: 'es' }]),
    );
    await expect(getGate(client)).resolves.toEqual(
      ok({ state: 'active', rulesVersionDue: null, uiLanguage: 'es' }),
    );
  });

  it('maps a missing due version and an unknown language to null', async () => {
    const { client } = fakeClient(
      ok([{ state: 'active', rules_version_due: null, ui_language: 'de' }]),
    );
    await expect(getGate(client)).resolves.toEqual(
      ok({ state: 'active', rulesVersionDue: null, uiLanguage: null }),
    );
  });

  it('reports no row as not_found', async () => {
    const { client } = fakeClient(ok([]));
    await expect(getGate(client)).resolves.toEqual(err('not_found'));
  });

  it('reports a state it does not know as unknown', async () => {
    const { client } = fakeClient(ok([{ state: 'banished', rules_version_due: null }]));
    await expect(getGate(client)).resolves.toEqual(err('unknown'));
  });

  it('passes errors through', async () => {
    const { client } = fakeClient(err('unauthenticated'));
    await expect(getGate(client)).resolves.toEqual(err('unauthenticated'));
  });

  it('records an active day', async () => {
    const { client, rpc } = fakeClient(ok(true));
    await expect(touchActiveDay(client)).resolves.toEqual(ok(true));
    expect(rpc).toHaveBeenCalledWith('touch_active_day', {});
  });

  it('knows who may take part', () => {
    expect(isParticipant({ state: 'active', rulesVersionDue: null })).toBe(true);
    expect(isParticipant({ state: 'active', rulesVersionDue: 3 })).toBe(false);
    expect(isParticipant({ state: 'suspended', rulesVersionDue: null })).toBe(false);
    expect(isAccessState('age_ineligible')).toBe(true);
    expect(isAccessState('admin')).toBe(false);
  });
});

it('counts days as the database does, in Louisiana time', () => {
  const evening = communityDay(Date.parse('2027-01-11T02:00:00Z'));
  expect(communityDay(Date.parse('2027-01-11T05:59:59Z'))).toBe(evening);
  expect(communityDay(Date.parse('2027-01-11T06:00:00Z'))).not.toBe(evening);
});
