import { ok, type Client } from '@kv/kernel';
import { fireEvent, waitFor } from '@testing-library/react-native';
import { renderRouter, screen } from 'expo-router/testing-library';
import { Text } from 'react-native';

const queueRow = (id: string, wait: number) => ({
  case_id: id,
  subject_type: 'comment',
  subject_id: `s-${id}`,
  opened_at: '2026-12-16T10:00:00Z',
  wait_seconds: wait,
  report_count: 1,
  reasons: ['spam'],
  next_cursor: null,
});

const mockRpc = jest.fn(async (name: string, args: Record<string, unknown>) => {
  if (name === 'get_my_roles') return ok(['moderator']);
  if (name === 'list_queue') return ok([queueRow('q1', 90_000), queueRow('q2', 600)]);
  if (name === 'get_case') {
    return ok({
      case_id: args.case,
      subject_type: 'comment',
      subject_id: 's-q1',
      scope_kind: 'global',
      scope_id: null,
      state: 'open',
      opened_at: '2026-12-16T10:00:00Z',
      closed_at: null,
      evidence: [{ snapshot: { text: 'Cheap watches' }, taken_at: '2026-12-16T10:00:00Z' }],
      reports: [{ reason: 'spam', created_at: '2026-12-16T10:00:00Z' }],
      actions: [],
    });
  }
  return ok(1);
});
const mockClient = { rpc: mockRpc } as unknown as Client;

jest.mock('@/session', () => ({ getClient: () => mockClient }));

async function open() {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const Layout = require('../app/(app)/moderation/_layout').default;
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const Queue = require('../app/(app)/moderation/queue').default;
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const Case = require('../app/(app)/moderation/case/[id]').default;
  await renderRouter(
    {
      '(app)/moderation/_layout': Layout,
      '(app)/moderation/queue': Queue,
      '(app)/moderation/case/[id]': Case,
      '(app)/actor/[id]': () => <Text>profile</Text>,
    },
    { initialUrl: '/moderation/queue' },
  );
}

test('the queue opens a case; deciding it goes back and the case is gone', async () => {
  await open();
  expect(screen.getByRole('header', { name: 'Moderation queue' })).toBeTruthy();
  expect(await screen.findByText('1 waiting more than 24 hours')).toBeTruthy();
  await fireEvent.press(screen.getAllByTestId('queue-row')[0]!);
  expect(screen).toHavePathname('/moderation/case/q1');
  expect(await screen.findByText('Cheap watches')).toBeTruthy();
  expect(screen.getByRole('header', { name: 'Moderation case' })).toBeTruthy();
  await fireEvent.press(screen.getByRole('radio', { name: 'Hide' }));
  await fireEvent.changeText(screen.getByLabelText('Note for the record (required)'), 'Spam');
  await fireEvent.press(screen.getByRole('button', { name: 'Apply: Hide' }));
  expect(mockRpc).toHaveBeenCalledWith('act', {
    case_or_subject: { case_id: 'q1' },
    action: 'hide',
    note: 'Spam',
  });
  await waitFor(() => expect(screen).toHavePathname('/moderation/queue'));
  await waitFor(() => expect(screen.getAllByTestId('queue-row')).toHaveLength(1));
  expect(screen.getByText('0 waiting more than 24 hours')).toBeTruthy();
});
