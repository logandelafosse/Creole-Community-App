// K89: a group's reports, for its organizers. The queue and the case come
// from the moderation module with the group's scope; the routes sit outside
// the staff-only moderation routes.
import { ok, type Client } from '@kv/kernel';
import { fireEvent, waitFor } from '@testing-library/react-native';
import { Stack } from 'expo-router';
import { renderRouter, screen } from 'expo-router/testing-library';
import { Text } from 'react-native';

const queueRow = (id: string) => ({
  case_id: id,
  subject_type: 'post',
  subject_id: `s-${id}`,
  opened_at: '2026-12-16T10:00:00Z',
  wait_seconds: 600,
  report_count: 1,
  reasons: ['spam'],
  next_cursor: null,
});

const mockRpc = jest.fn(async (name: string, args: Record<string, unknown>) => {
  if (name === 'list_queue') return ok([queueRow('q1'), queueRow('q2')]);
  if (name === 'get_case') {
    return ok({
      case_id: args.case,
      subject_type: 'post',
      subject_id: 's-q1',
      scope_kind: 'group',
      scope_id: 'g1',
      state: 'open',
      opened_at: '2026-12-16T10:00:00Z',
      closed_at: null,
      evidence: [{ snapshot: { text: 'Off-topic ad' }, taken_at: '2026-12-16T10:00:00Z' }],
      reports: [{ reason: 'spam', created_at: '2026-12-16T10:00:00Z' }],
      actions: [],
    });
  }
  return ok(1);
});
const mockClient = { rpc: mockRpc } as unknown as Client;

jest.mock('@/session', () => ({ getClient: () => mockClient }));

test("an organizer reviews the group's reports and hides a post, with an organizer's choices only", async () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const Queue = require('../app/(app)/group/queue/[id]').default;
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const Case = require('../app/(app)/group/case/[id]').default;
  await renderRouter(
    {
      // The app's stack keeps the queue mounted under the case, as in the app.
      '(app)/_layout': () => <Stack screenOptions={{ headerShown: false }} />,
      '(app)/group/queue/[id]': Queue,
      '(app)/group/case/[id]': Case,
      '(app)/actor/[id]': () => <Text>profile</Text>,
    },
    { initialUrl: '/group/queue/g1' },
  );
  expect(screen.getByRole('header', { name: 'Group reports' })).toBeTruthy();
  await waitFor(() => expect(screen.getAllByTestId('queue-row')).toHaveLength(2));
  expect(mockRpc).toHaveBeenCalledWith('list_queue', { scope_kind: 'group', scope_id: 'g1' });
  await fireEvent.press(screen.getAllByTestId('queue-row')[0]!);
  expect(screen).toHavePathname('/group/case/q1');
  expect(await screen.findByText('Off-topic ad')).toBeTruthy();
  expect(screen.getByRole('header', { name: 'Group report' })).toBeTruthy();
  expect(screen.queryByRole('radio', { name: 'Warn' })).toBeNull();
  expect(screen.queryByRole('radio', { name: 'Suspend' })).toBeNull();
  await fireEvent.press(screen.getByRole('radio', { name: 'Hide' }));
  await fireEvent.changeText(screen.getByLabelText('Note for the record (required)'), 'Ad');
  await fireEvent.press(screen.getByRole('button', { name: 'Apply: Hide' }));
  expect(mockRpc).toHaveBeenCalledWith('act', {
    case_or_subject: { case_id: 'q1' },
    action: 'hide',
    note: 'Ad',
  });
  await waitFor(() => expect(screen).toHavePathname('/group/queue/g1'));
  await waitFor(() => expect(screen.getAllByTestId('queue-row')).toHaveLength(1));
});
