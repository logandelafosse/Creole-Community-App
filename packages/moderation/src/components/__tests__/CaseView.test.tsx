import { err, ok, type Client } from '@kv/kernel';
import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';

import { Text } from 'react-native';

import { smallTouchTargets, unlabeledControls } from '../../../../../tools/jest/a11y-helpers';
import { CaseView, isDecided } from '../../native';

type Rpc = (name: string, args: Record<string, unknown>) => unknown;

function fakeClient(rpc: Rpc) {
  const fn = jest.fn(async (name: string, args: Record<string, unknown>) => rpc(name, args));
  return { client: { rpc: fn } as unknown as Client, rpc: fn };
}

const AT = '2026-12-16T10:00:00Z';
const logged = { action_id: 7, action: 'hide', scope_kind: 'global', created_at: AT };
const msg = (id: string, text: string) => ({ message_id: id, text, created_at: AT });

const caseRow = (type: string, snapshot: unknown, extra: Record<string, unknown> = {}) => ({
  case_id: 'k1',
  subject_type: type,
  subject_id: 's1',
  scope_kind: 'global',
  scope_id: null,
  state: 'open',
  opened_at: AT,
  closed_at: null,
  evidence: snapshot === undefined ? [] : [{ snapshot, taken_at: AT }],
  reports: [
    { reason: 'spam', note: 'Selling things', created_at: AT },
    { reason: 'hate', created_at: '2026-12-16T11:00:00Z' },
  ],
  actions: [{ ...logged, note: 'Hid it while we look' }],
  ...extra,
});

const reader = (c: unknown, onAct: Rpc = () => ok(9)) =>
  fakeClient((name, args) => (name === 'get_case' ? ok(c) : onAct(name, args)));

function renderCase(client: Client, onDone = jest.fn(), onOpenActor = jest.fn()) {
  return render(<CaseView client={client} caseId="k1" onDone={onDone} onOpenActor={onOpenActor} />);
}

describe('CaseView', () => {
  test('shows the reported post, the reports with reasons and notes, and past actions', async () => {
    const { client, rpc } = reader(
      caseRow('post', {
        post_id: 's1',
        author_actor_id: 'au1',
        text: 'Buy now!',
        photo_media_ids: ['m1', 'm2'],
        link_url: 'https://spam.example',
        state: 'published',
      }),
    );
    const onOpenActor = jest.fn();
    const view = await renderCase(client, jest.fn(), onOpenActor);
    expect(await screen.findByText('Buy now!')).toBeTruthy();
    expect(rpc).toHaveBeenCalledWith('get_case', { case: 'k1' });
    expect(screen.getByText('Photos: 2')).toBeTruthy();
    expect(screen.getByText('Link: https://spam.example')).toBeTruthy();
    expect(screen.getByText('Spam')).toBeTruthy();
    expect(screen.getByText('Selling things')).toBeTruthy();
    expect(screen.getByText('Hate')).toBeTruthy();
    expect(screen.getByText('Hid it while we look')).toBeTruthy();
    expect(unlabeledControls(view.toJSON())).toEqual([]);
    expect(smallTouchTargets(view.toJSON())).toEqual([]);
    await fireEvent.press(screen.getByRole('button', { name: "Open the author's profile" }));
    expect(onOpenActor).toHaveBeenCalledWith('au1');
  });

  test.each([
    ['comment', { comment_id: 's1', author_actor_id: 'au1', text: 'Rude reply' }, 'Rude reply'],
    [
      'profile',
      { actor_id: 's1', kind: 'member', display_name: 'Fake Ada', bio: 'Not really Ada' },
      'Not really Ada',
    ],
    [
      'profile',
      { display_name: 'Fake Ada', professions: ['nurse', 'cook'] },
      'Nurse, Cook or caterer',
    ],
  ])('shows a reported %s', async (type, snapshot, text) => {
    const { client } = reader(caseRow(type, snapshot));
    await renderCase(client);
    expect(await screen.findByText(text)).toBeTruthy();
  });

  test('shows a reported message with the messages before it, the reported one marked', async () => {
    const { client } = reader(
      caseRow('message', {
        message_id: 'x2',
        conversation_id: 'v1',
        messages: [msg('x1', 'Hi'), msg('x2', 'Threat')],
      }),
    );
    await renderCase(client);
    expect(await screen.findByLabelText('Reported message: Threat')).toBeTruthy();
    expect(screen.getByLabelText('Earlier message: Hi')).toBeTruthy();
  });

  test.each([
    ['post', { text: 'Look', photo_media_ids: ['m1', 'm2'] }, 'm1 m2'],
    ['profile', { display_name: 'Fake Ada', avatar_media_id: 'face' }, 'face'],
  ])('draws the photos a %s snapshot names', async (type, snapshot, drawn) => {
    const { client } = reader(caseRow(type, snapshot));
    await render(
      <CaseView
        client={client}
        caseId="k1"
        onDone={jest.fn()}
        onOpenActor={jest.fn()}
        renderPhotos={(ids) => <Text>{ids.join(' ')}</Text>}
      />,
    );
    expect(await screen.findByText(drawn)).toBeTruthy();
    expect(screen.getByText(`Photos: ${drawn.split(' ').length}`)).toBeTruthy();
  });

  test('a subject that was gone before the first report says nothing was saved', async () => {
    const { client } = reader(caseRow('post', null));
    await renderCase(client);
    expect(
      await screen.findByText('Nothing was saved. It was gone before the first report.'),
    ).toBeTruthy();
  });

  test('an action needs a note, then closes the case and leaves', async () => {
    const { client, rpc } = reader(caseRow('comment', { text: 'Rude reply' }));
    const onDone = jest.fn();
    await renderCase(client, onDone);
    await fireEvent.press(await screen.findByRole('radio', { name: 'Hide' }));
    await fireEvent.press(screen.getByRole('button', { name: 'Apply: Hide' }));
    expect(await screen.findByText('Add a note before you act.')).toBeTruthy();
    expect(rpc).not.toHaveBeenCalledWith('act', expect.anything());
    await fireEvent.changeText(
      screen.getByLabelText('Note for the record (required)'),
      ' Insulting ',
    );
    await fireEvent.press(screen.getByRole('button', { name: 'Apply: Hide' }));
    expect(rpc).toHaveBeenCalledWith('act', {
      case_or_subject: { case_id: 'k1' },
      action: 'hide',
      note: 'Insulting',
    });
    expect(onDone).toHaveBeenCalled();
    expect(isDecided('k1')).toBe(true);
  });

  test('a suspension sends the end of the chosen duration', async () => {
    const now = Date.parse('2026-12-18T12:00:00Z');
    jest.spyOn(Date, 'now').mockReturnValue(now);
    const { client, rpc } = reader(caseRow('profile', { display_name: 'Fake Ada' }));
    await renderCase(client);
    await fireEvent.press(await screen.findByRole('radio', { name: 'Suspend' }));
    expect(screen.getByRole('radio', { name: '1 day' }).props.accessibilityState).toMatchObject({
      checked: true,
    });
    await fireEvent.press(screen.getByRole('radio', { name: '7 days' }));
    await fireEvent.changeText(screen.getByLabelText('Note for the record (required)'), 'Repeat');
    await fireEvent.press(screen.getByRole('button', { name: 'Apply: Suspend' }));
    expect(rpc).toHaveBeenCalledWith('act', {
      case_or_subject: { case_id: 'k1' },
      action: 'suspend',
      note: 'Repeat',
      until: new Date(now + 7 * 24 * 3600 * 1000).toISOString(),
    });
    jest.restoreAllMocks();
  });

  test('a case another moderator decided says so and leaves the queue', async () => {
    const c = caseRow('post', { text: 'x' }, { case_id: 'k2' });
    const { client } = reader(c, () => err('already_decided'));
    const onDone = jest.fn();
    await renderCase(client, onDone);
    await fireEvent.press(await screen.findByRole('radio', { name: 'Dismiss' }));
    await fireEvent.changeText(screen.getByLabelText('Note for the record (required)'), 'Fine');
    await fireEvent.press(screen.getByRole('button', { name: 'Apply: Dismiss' }));
    expect(await screen.findByText('Another moderator already decided this case.')).toBeTruthy();
    expect(isDecided('k2')).toBe(true);
    expect(onDone).not.toHaveBeenCalled();
  });

  describe('held before it was published', () => {
    const LATER = '2026-12-16T10:05:00.123456+00:00';
    const evidence = [
      { snapshot: { text: 'First words', state: 'held' }, taken_at: AT },
      { snapshot: { text: 'Second words', state: 'held' }, taken_at: LATER },
    ];
    const held = (extra: Record<string, unknown> = {}) =>
      caseRow('post', undefined, { evidence, reports: [], actions: [], waiting: true, ...extra });

    test('shows the newest text and publishes exactly that one', async () => {
      const { client, rpc } = reader(held({ case_id: 'k3' }));
      const onDone = jest.fn();
      const view = await renderCase(client, onDone);
      expect(await screen.findByText('Second words')).toBeTruthy();
      expect(screen.queryByText('First words')).toBeNull();
      expect(screen.getByRole('header', { name: 'Waiting to be published' })).toBeTruthy();
      expect(screen.queryByRole('header', { name: 'What was reported' })).toBeNull();
      expect(screen.getByText('No member reported this. A check caught it.')).toBeTruthy();
      expect(screen.getByText(/To close this case, publish it or hide it\.$/)).toBeTruthy();
      expect(screen.queryByRole('radio', { name: 'Restore' })).toBeNull();
      expect(screen.queryByRole('radio', { name: 'Dismiss' })).toBeNull();
      expect(unlabeledControls(view.toJSON())).toEqual([]);
      await fireEvent.press(screen.getByRole('radio', { name: 'Publish' }));
      await fireEvent.changeText(screen.getByLabelText('Note for the record (required)'), 'Fine');
      await fireEvent.press(screen.getByRole('button', { name: 'Apply: Publish' }));
      expect(rpc).toHaveBeenCalledWith('act', {
        case_or_subject: { case_id: 'k3', seen: LATER },
        action: 'restore',
        note: 'Fine',
      });
      expect(onDone).toHaveBeenCalled();
    });

    test('text changed since: says so and shows the latest', async () => {
      let row = held({ case_id: 'k4' });
      const { client } = fakeClient((name) => (name === 'get_case' ? ok(row) : err('conflict')));
      const onDone = jest.fn();
      await renderCase(client, onDone);
      await fireEvent.press(await screen.findByRole('radio', { name: 'Publish' }));
      await fireEvent.changeText(screen.getByLabelText('Note for the record (required)'), 'Fine');
      await fireEvent.press(screen.getByRole('button', { name: 'Apply: Publish' }));
      expect(await screen.findByText(/The author changed this after you opened it/)).toBeTruthy();
      expect(onDone).not.toHaveBeenCalled();
      const third = { snapshot: { text: 'Third words', state: 'held' }, taken_at: LATER };
      row = held({ case_id: 'k4', evidence: [...evidence, third] });
      await fireEvent.press(screen.getByRole('button', { name: 'Show the latest' }));
      expect(await screen.findByText('Third words')).toBeTruthy();
      // The note stays, ready for the decision on the new text.
      expect(screen.getByLabelText('Note for the record (required)').props.value).toBe('Fine');
      expect(screen.queryByText(/The author changed this/)).toBeNull();
    });

    test('after a warning the case stays on screen, still waiting', async () => {
      let actions: unknown[] = [];
      const { client, rpc } = fakeClient((name) => {
        if (name === 'get_case') return ok(held({ case_id: 'k6', actions }));
        actions = [{ ...logged, action: 'warn', note: 'Please be kind' }];
        return ok(8);
      });
      const onDone = jest.fn();
      await renderCase(client, onDone);
      await fireEvent.press(await screen.findByRole('radio', { name: 'Warn' }));
      await fireEvent.changeText(screen.getByLabelText('Note for the record (required)'), 'Kind');
      await fireEvent.press(screen.getByRole('button', { name: 'Apply: Warn' }));
      expect(await screen.findByText('Please be kind')).toBeTruthy();
      expect(rpc).toHaveBeenCalledWith('act', expect.objectContaining({ action: 'warn' }));
      expect(screen.getByRole('radio', { name: 'Publish' })).toBeTruthy();
      expect(onDone).not.toHaveBeenCalled();
      expect(isDecided('k6')).toBe(false);
    });

    test('a dismissal refused because the author edited in a held word goes away on refresh', async () => {
      let row = caseRow('post', { text: 'Fine words', state: 'published' }, { case_id: 'k7' });
      const { client } = fakeClient((name) => (name === 'get_case' ? ok(row) : err('conflict')));
      await renderCase(client);
      await fireEvent.press(await screen.findByRole('radio', { name: 'Dismiss' }));
      await fireEvent.changeText(screen.getByLabelText('Note for the record (required)'), 'Fine');
      await fireEvent.press(screen.getByRole('button', { name: 'Apply: Dismiss' }));
      expect(await screen.findByText(/The author changed this after you opened it/)).toBeTruthy();
      row = held({ case_id: 'k7' });
      await fireEvent.press(screen.getByRole('button', { name: 'Show the latest' }));
      expect(await screen.findByText('Second words')).toBeTruthy();
      expect(screen.queryByRole('radio', { name: 'Dismiss' })).toBeNull();
      expect(screen.queryByRole('button', { name: /^Apply/ })).toBeNull();
    });

    test('a hidden one in a reopened case can be dismissed', async () => {
      const { client } = reader(held({ waiting: false }));
      await renderCase(client);
      expect(await screen.findByText('Second words')).toBeTruthy();
      expect(screen.queryByRole('header', { name: 'Waiting to be published' })).toBeNull();
      expect(screen.getByRole('radio', { name: 'Dismiss' })).toBeTruthy();
      expect(screen.getByRole('radio', { name: 'Restore' })).toBeTruthy();
    });

    test('a closed case shows both texts, and a restore still names the newest', async () => {
      const row = held({ case_id: 'k5', state: 'dismissed', waiting: false });
      const { client, rpc } = fakeClient((name) =>
        name === 'get_case' ? ok(row) : err('conflict'),
      );
      await renderCase(client);
      expect(await screen.findByText('Second words')).toBeTruthy();
      expect(screen.getByText('First words')).toBeTruthy();
      expect(screen.queryByRole('header', { name: 'Waiting to be published' })).toBeNull();
      await fireEvent.press(screen.getByRole('radio', { name: 'Restore' }));
      await fireEvent.changeText(screen.getByLabelText('Note for the record (required)'), 'Fine');
      await fireEvent.press(screen.getByRole('button', { name: 'Apply: Restore' }));
      expect(rpc).toHaveBeenCalledWith('act', {
        case_or_subject: { case_id: 'k5', seen: LATER },
        action: 'restore',
        note: 'Fine',
      });
      expect(await screen.findByText('A newer report on this is open.')).toBeTruthy();
    });

    test('once published, a reopened case does not say it waits', async () => {
      const published = { ...logged, action: 'restore', created_at: '2026-12-16T10:06:00+00:00' };
      const { client } = reader(held({ actions: [published], waiting: false }));
      await renderCase(client);
      expect(await screen.findByText('Second words')).toBeTruthy();
      expect(screen.queryByRole('header', { name: 'Waiting to be published' })).toBeNull();
      expect(screen.getByRole('radio', { name: 'Restore' })).toBeTruthy();
    });

    test('a reported post its author edited into a held one shows both texts', async () => {
      const first = { snapshot: { text: 'Reported words', state: 'published' }, taken_at: AT };
      const { client } = reader(
        held({
          evidence: [first, evidence[1]],
          reports: [{ reason: 'spam', note: null, created_at: AT }],
        }),
      );
      await renderCase(client);
      expect(await screen.findByText('Second words')).toBeTruthy();
      expect(screen.getByText('Reported words')).toBeTruthy();
      expect(screen.queryByText('No member reported this. A check caught it.')).toBeNull();
    });
  });

  test('a closed case offers no dismiss', async () => {
    const { client } = reader(caseRow('post', { text: 'x' }, { state: 'resolved' }));
    await renderCase(client);
    expect(await screen.findByText('This case is closed.')).toBeTruthy();
    expect(screen.queryByRole('radio', { name: 'Dismiss' })).toBeNull();
    expect(screen.getByRole('radio', { name: 'Warn' })).toBeTruthy();
  });

  test('a refused case says it cannot be reviewed, without naming roles', async () => {
    const { client } = fakeClient(() => err('forbidden'));
    await renderCase(client);
    expect(await screen.findByText("You can't review this case.")).toBeTruthy();
  });
  test("in a group's queue an organizer is offered hide, restore and dismiss only", async () => {
    const { client } = reader(
      caseRow('post', { text: 'x' }, { scope_kind: 'group', scope_id: 'g1' }),
    );
    await render(
      <CaseView
        client={client}
        caseId="k1"
        scope="group"
        onDone={jest.fn()}
        onOpenActor={jest.fn()}
      />,
    );
    await screen.findByText('x');
    const chips = screen.getAllByRole('radio').map((c) => c.props.accessibilityLabel ?? '');
    expect(screen.getByRole('radio', { name: 'Hide' })).toBeTruthy();
    expect(screen.getByRole('radio', { name: 'Restore' })).toBeTruthy();
    expect(screen.getByRole('radio', { name: 'Dismiss' })).toBeTruthy();
    expect(screen.queryByRole('radio', { name: 'Warn' })).toBeNull();
    expect(screen.queryByRole('radio', { name: 'Suspend' })).toBeNull();
    expect(chips).toHaveLength(3);
    // The organizer is in the group already: no note about it.
    expect(screen.queryByText('Reported in a group. Its organizers can decide it too.')).toBeNull();
  });

  test('a moderator sees that a case is in a group, and who took each past action', async () => {
    const { client } = reader(
      caseRow(
        'post',
        { text: 'x' },
        {
          scope_kind: 'group',
          scope_id: 'g1',
          actions: [
            { ...logged, action_id: 1, scope_kind: 'group', note: 'Off topic' },
            { ...logged, action_id: 2, action: 'reopen', note: 'Second look' },
          ],
        },
      ),
    );
    await renderCase(client);
    expect(
      await screen.findByText('Reported in a group. Its organizers can decide it too.'),
    ).toBeTruthy();
    expect(screen.getByText('By a group organizer')).toBeTruthy();
    expect(screen.getByText('Reopen')).toBeTruthy();
    expect(screen.getByText('By a moderator')).toBeTruthy();
  });

  test('a moderator reopens a closed case and sees it open again, without leaving', async () => {
    let state = 'resolved';
    const { client, rpc } = fakeClient((name) => {
      if (name === 'get_case') return ok(caseRow('post', { text: 'x' }, { state }));
      state = 'open';
      return ok(10);
    });
    const onDone = jest.fn();
    await renderCase(client, onDone);
    expect(await screen.findByText('This case is closed.')).toBeTruthy();
    await fireEvent.press(screen.getByRole('radio', { name: 'Reopen' }));
    await fireEvent.changeText(screen.getByLabelText('Note for the record (required)'), 'Look');
    await fireEvent.press(screen.getByRole('button', { name: 'Apply: Reopen' }));
    expect(rpc).toHaveBeenCalledWith('act', {
      case_or_subject: { case_id: 'k1' },
      action: 'reopen',
      note: 'Look',
    });
    await waitFor(() => expect(screen.queryByText('This case is closed.')).toBeNull());
    expect(screen.getByRole('radio', { name: 'Dismiss' })).toBeTruthy();
    expect(screen.queryByRole('radio', { name: 'Reopen' })).toBeNull();
    expect(onDone).not.toHaveBeenCalled();
  });

  test('a reopen refused while a newer report is open says so', async () => {
    const { client } = fakeClient((name) =>
      name === 'get_case'
        ? ok(caseRow('post', { text: 'x' }, { state: 'resolved' }))
        : err('invalid'),
    );
    await renderCase(client);
    expect(await screen.findByText('This case is closed.')).toBeTruthy();
    await fireEvent.press(screen.getByRole('radio', { name: 'Reopen' }));
    await fireEvent.changeText(screen.getByLabelText('Note for the record (required)'), 'Look');
    await fireEvent.press(screen.getByRole('button', { name: 'Apply: Reopen' }));
    expect(await screen.findByText('A newer report on this is open.')).toBeTruthy();
    expect(screen.getByText('This case is closed.')).toBeTruthy();
  });

  test('an open case, or an organizer, is offered no reopen', async () => {
    const open = reader(caseRow('post', { text: 'x' }));
    await renderCase(open.client);
    await screen.findByText('x');
    expect(screen.queryByRole('radio', { name: 'Reopen' })).toBeNull();
    const closed = reader(caseRow('post', { text: 'y' }, { state: 'dismissed' }));
    await render(
      <CaseView
        client={closed.client}
        caseId="k1"
        scope="group"
        onDone={jest.fn()}
        onOpenActor={jest.fn()}
      />,
    );
    await screen.findByText('y');
    expect(screen.queryByRole('radio', { name: 'Reopen' })).toBeNull();
  });
});
