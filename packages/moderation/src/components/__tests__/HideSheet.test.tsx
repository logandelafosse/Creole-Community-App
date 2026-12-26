import { err, ok, type Client } from '@kv/kernel';
import { PortalHost } from '@kv/ui/native';
import { fireEvent, render, screen } from '@testing-library/react-native';

import { unlabeledControls } from '../../../../../tools/jest/a11y-helpers';
import { HideSheet } from '../../native';

function fakeClient(result: unknown) {
  const rpc = jest.fn(async () => result);
  return { client: { rpc } as unknown as Client, rpc };
}

async function show(client: Client, subjectType: 'post' | 'comment' = 'post') {
  const onHidden = jest.fn();
  const onOpenChange = jest.fn();
  const view = await render(
    <>
      <HideSheet
        open
        onOpenChange={onOpenChange}
        client={client}
        subjectType={subjectType}
        subjectId="s1"
        onHidden={onHidden}
      />
      <PortalHost />
    </>,
  );
  return { view, onHidden, onOpenChange };
}

describe('HideSheet', () => {
  test('an organizer hides a post with a note for the record', async () => {
    const { client, rpc } = fakeClient(ok(3));
    const { view, onHidden } = await show(client);
    expect(await screen.findByText('Hide this post?')).toBeTruthy();
    // It scrolls, so Hide can be reached above the keyboard.
    expect(screen.getByTestId('sheet-scroll')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Hide' }).props.accessibilityState).toMatchObject({
      disabled: true,
    });
    expect(unlabeledControls(view.toJSON())).toEqual([]);
    await fireEvent.changeText(screen.getByLabelText('Note for the record (required)'), ' Spam ');
    await fireEvent.press(screen.getByRole('button', { name: 'Hide' }));
    expect(rpc).toHaveBeenCalledWith('act', {
      case_or_subject: { subject_type: 'post', subject_id: 's1' },
      action: 'hide',
      note: 'Spam',
    });
    expect(onHidden).toHaveBeenCalled();
  });

  test('a refusal says why and keeps the sheet open', async () => {
    const { client } = fakeClient(err('forbidden'));
    const { onHidden, onOpenChange } = await show(client, 'comment');
    expect(await screen.findByText('Hide this comment?')).toBeTruthy();
    await fireEvent.changeText(screen.getByLabelText('Note for the record (required)'), 'Rude');
    await fireEvent.press(screen.getByRole('button', { name: 'Hide' }));
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(onHidden).not.toHaveBeenCalled();
    await fireEvent.press(screen.getByRole('button', { name: 'Cancel' }));
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });
});
