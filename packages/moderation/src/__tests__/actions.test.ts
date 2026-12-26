import { err, ok, type Client } from '@kv/kernel';

import { act, getCase, listActions, listQueue, undoAction } from '../index';

function fakeClient(result: unknown) {
  const rpc = jest.fn(async () => result);
  return { client: { rpc } as unknown as Client, rpc };
}

describe('listQueue', () => {
  const row = {
    case_id: 'c1',
    subject_type: 'post',
    subject_id: 'p1',
    opened_at: '2026-12-18T10:00:00Z',
    wait_seconds: 90,
    report_count: 2,
    reasons: ['spam', 'hate'],
    next_cursor: 'n1',
  };

  it('reads one scope and maps the rows', async () => {
    const { client, rpc } = fakeClient(ok([row]));
    await expect(listQueue(client, { kind: 'group', id: 'g1' })).resolves.toEqual(
      ok({
        items: [
          {
            caseId: 'c1',
            subjectType: 'post',
            subjectId: 'p1',
            openedAt: '2026-12-18T10:00:00Z',
            waitSeconds: 90,
            reportCount: 2,
            reasons: ['spam', 'hate'],
          },
        ],
        next: 'n1',
      }),
    );
    expect(rpc).toHaveBeenCalledWith('list_queue', { scope_kind: 'group', scope_id: 'g1' });
  });

  it('sends no scope id for the global queue, and the cursor when given', async () => {
    const { client, rpc } = fakeClient(ok([]));
    await expect(listQueue(client, { kind: 'global' }, 'c')).resolves.toEqual(
      ok({ items: [], next: null }),
    );
    expect(rpc).toHaveBeenCalledWith('list_queue', { scope_kind: 'global', cursor: 'c' });
  });

  it('passes errors through', async () => {
    const { client } = fakeClient(err('forbidden'));
    await expect(listQueue(client, { kind: 'global' })).resolves.toEqual(err('forbidden'));
  });
});

describe('getCase', () => {
  it('maps the case, keeping the reporter only when the server sends one', async () => {
    const { client, rpc } = fakeClient(
      ok({
        case_id: 'c1',
        subject_type: 'comment',
        subject_id: 's1',
        scope_kind: 'global',
        scope_id: null,
        state: 'open',
        waiting: true,
        opened_at: 't0',
        closed_at: null,
        evidence: [{ snapshot: { text: 'x' }, taken_at: 't0' }],
        reports: [
          { reason: 'spam', note: 'n', created_at: 't1', reporter_actor_id: 'a1' },
          { reason: 'hate', created_at: 't2' },
        ],
        actions: [
          {
            action_id: 7,
            action: 'hide',
            note: 'why',
            case_id: 'c1',
            scope_kind: 'global',
            created_at: 't3',
            by_actor_id: 'm1',
          },
        ],
      }),
    );
    const res = await getCase(client, 'c1');
    expect(rpc).toHaveBeenCalledWith('get_case', { case: 'c1' });
    expect(res).toEqual(
      ok({
        caseId: 'c1',
        subjectType: 'comment',
        subjectId: 's1',
        scope: { kind: 'global' },
        state: 'open',
        waiting: true,
        openedAt: 't0',
        closedAt: null,
        evidence: [{ snapshot: { text: 'x' }, takenAt: 't0' }],
        reports: [
          { reason: 'spam', note: 'n', createdAt: 't1', reporterActorId: 'a1' },
          { reason: 'hate', note: null, createdAt: 't2' },
        ],
        actions: [
          {
            actionId: 7,
            action: 'hide',
            note: 'why',
            caseId: 'c1',
            scopeKind: 'global',
            createdAt: 't3',
            byActorId: 'm1',
          },
        ],
      }),
    );
  });

  it('refuses a reply that is not a case', async () => {
    const { client } = fakeClient(ok(null));
    await expect(getCase(client, 'c1')).resolves.toEqual(err('unknown'));
  });
});

describe('act', () => {
  it('acts on a case with a trimmed note', async () => {
    const { client, rpc } = fakeClient(ok(12));
    await expect(act(client, { caseId: 'c1' }, 'hide', '  spam  ')).resolves.toEqual(ok(12));
    expect(rpc).toHaveBeenCalledWith('act', {
      case_or_subject: { case_id: 'c1' },
      action: 'hide',
      note: 'spam',
    });
  });

  it('acts on a subject, and sends the end of a suspension', async () => {
    const { client, rpc } = fakeClient(ok(13));
    await act(client, { subjectType: 'profile', subjectId: 'a1' }, 'suspend', 'abuse', {
      until: '2027-01-01T00:00:00.000Z',
    });
    expect(rpc).toHaveBeenCalledWith('act', {
      case_or_subject: { subject_type: 'profile', subject_id: 'a1' },
      action: 'suspend',
      note: 'abuse',
      until: '2027-01-01T00:00:00.000Z',
    });
  });

  it('checks the note and the end before sending', async () => {
    const { client, rpc } = fakeClient(ok(1));
    await expect(act(client, { caseId: 'c1' }, 'dismiss', '   ')).resolves.toEqual(
      err('invalid', { fields: { note: 'required' } }),
    );
    await expect(act(client, { caseId: 'c1' }, 'warn', 'x'.repeat(1001))).resolves.toEqual(
      err('invalid', { fields: { note: 'too_long' } }),
    );
    await expect(act(client, { caseId: 'c1' }, 'suspend', 'abuse')).resolves.toEqual(
      err('invalid', { fields: { until: 'required' } }),
    );
    expect(rpc).not.toHaveBeenCalled();
  });

  it('passes errors through', async () => {
    const { client } = fakeClient(err('forbidden'));
    await expect(act(client, { caseId: 'c1' }, 'warn', 'spam')).resolves.toEqual(err('forbidden'));
  });

  it('reopens a case, never a subject (K89)', async () => {
    const { client, rpc } = fakeClient(ok(14));
    await expect(act(client, { caseId: 'c1' }, 'reopen', 'second look')).resolves.toEqual(ok(14));
    expect(rpc).toHaveBeenCalledWith('act', {
      case_or_subject: { case_id: 'c1' },
      action: 'reopen',
      note: 'second look',
    });
    rpc.mockClear();
    await expect(
      act(client, { subjectType: 'post', subjectId: 'p1' }, 'reopen', 'look'),
    ).resolves.toEqual(err('invalid'));
    expect(rpc).not.toHaveBeenCalled();
  });
});

describe('listActions', () => {
  const row = (id: number, next: string | null = null) => ({
    action_id: id,
    action: 'hide',
    scope_kind: 'group',
    scope_id: 'g1',
    subject_type: 'post',
    subject_id: 'p1',
    subject_account_id: 'a2',
    subject_name: 'Bea',
    by_account_id: 'a1',
    by_name: null,
    case_id: null,
    note: 'spam link',
    created_at: '2026-12-18T00:00:00Z',
    next_cursor: next,
    undo: id === 9 ? 'end_suspension' : 'something_new',
    suspended_until: id === 9 ? '2027-03-01T00:00:00Z' : null,
  });

  it('sends the filters and shapes a page, newest first, with its cursor', async () => {
    const { client, rpc } = fakeClient(ok([row(9), row(8, '8')]));
    await expect(
      listActions(client, { scope: 'group', byAccount: 'a1', subjectAccount: 'a2' }, '12'),
    ).resolves.toEqual(
      ok({
        items: [9, 8].map((id) => ({
          actionId: id,
          action: 'hide',
          scope: { kind: 'group', id: 'g1' },
          subjectType: 'post',
          subjectId: 'p1',
          subjectAccountId: 'a2',
          subjectName: 'Bea',
          byAccountId: 'a1',
          byName: null,
          caseId: null,
          note: 'spam link',
          createdAt: '2026-12-18T00:00:00Z',
          undo: id === 9 ? 'end_suspension' : null,
          suspendedUntil: id === 9 ? '2027-03-01T00:00:00Z' : null,
        })),
        next: '8',
      }),
    );
    expect(rpc).toHaveBeenCalledWith('list_actions', {
      filter: { scope_kind: 'group', by_account: 'a1', subject_account: 'a2' },
      cursor: '12',
    });
  });

  it('sends an empty filter and no cursor for the first page of everything', async () => {
    const { client, rpc } = fakeClient(ok([]));
    await expect(listActions(client)).resolves.toEqual(ok({ items: [], next: null }));
    expect(rpc).toHaveBeenCalledWith('list_actions', { filter: {} });
  });

  it('passes errors through', async () => {
    const { client } = fakeClient(err('forbidden'));
    await expect(listActions(client)).resolves.toEqual(err('forbidden'));
  });
});

describe('undoAction', () => {
  it('sends the action and the trimmed note', async () => {
    const { client, rpc } = fakeClient(ok(false));
    await expect(undoAction(client, 7, ' why ')).resolves.toEqual(ok(false));
    expect(rpc).toHaveBeenCalledWith('undo_action', { action_id: 7, note: 'why' });
  });
});
