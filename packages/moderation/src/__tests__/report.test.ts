import fs from 'node:fs';
import path from 'node:path';

import { err, ok, type Client } from '@kv/kernel';

import { REPORT_REASONS, report } from '../index';

function fakeClient(result: unknown) {
  const rpc = jest.fn(async () => result);
  return { client: { rpc } as unknown as Client, rpc };
}

describe('report', () => {
  it('sends the subject, reason and trimmed note', async () => {
    const { client, rpc } = fakeClient(ok(undefined));
    await expect(report(client, 'profile', 'p1', 'spam', '  hi  ')).resolves.toEqual(ok(null));
    expect(rpc).toHaveBeenCalledWith('report', {
      subject_type: 'profile',
      subject_id: 'p1',
      reason: 'spam',
      note: 'hi',
    });
  });

  it('leaves out an empty note', async () => {
    const { client, rpc } = fakeClient(ok(undefined));
    await report(client, 'profile', 'p1', 'other', '   ');
    expect(rpc).toHaveBeenCalledWith('report', {
      subject_type: 'profile',
      subject_id: 'p1',
      reason: 'other',
    });
  });

  it('passes errors through', async () => {
    const { client } = fakeClient(err('rate_limited'));
    await expect(report(client, 'profile', 'p1', 'spam')).resolves.toEqual(err('rate_limited'));
  });
});

test('the reasons match the database', () => {
  const sql = fs.readFileSync(
    path.resolve(__dirname, '../../../../supabase/migrations/0016_moderation_reports.sql'),
    'utf8',
  );
  const list = /reason text not null check \(reason in \(([^)]*)\)\)/.exec(sql)?.[1] ?? '';
  const inDb = [...list.matchAll(/'([a-z_]+)'/g)].map((m) => m[1]);
  expect([...REPORT_REASONS].sort()).toEqual(inDb.sort());
});
