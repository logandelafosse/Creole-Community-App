import { err, ok, type Client } from '@kv/kernel';
import { PortalHost } from '@kv/ui/native';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { Text } from 'react-native';

import { unlabeledControls } from '../../../../../tools/jest/a11y-helpers';
import { ReportSheet } from '../../native';

function fakeClient(result: unknown = ok(null)) {
  const rpc = jest.fn(async () => result);
  return { client: { rpc } as unknown as Client, rpc };
}

function renderSheet(client: Client, onOpenChange = jest.fn()) {
  return render(
    <>
      <ReportSheet
        open
        onOpenChange={onOpenChange}
        client={client}
        subjectType="profile"
        subjectId="b1"
        after={<Text>block or mute</Text>}
      />
      <PortalHost />
    </>,
  );
}

describe('ReportSheet', () => {
  test('sends a reason and a note, then thanks without naming anyone', async () => {
    const { client, rpc } = fakeClient();
    const view = await renderSheet(client);
    // It scrolls, so Send report can be reached above the keyboard.
    expect(screen.getByTestId('sheet-scroll')).toBeTruthy();
    expect(screen.getByTestId('report-send').props.accessibilityState).toMatchObject({
      disabled: true,
    });
    await fireEvent.press(screen.getByTestId('report-reason-harassment'));
    await fireEvent.changeText(screen.getByTestId('report-note'), '  keeps messaging me  ');
    expect(unlabeledControls(view.toJSON())).toEqual([]);
    await fireEvent.press(screen.getByTestId('report-send'));
    expect(await screen.findByText('Thanks for telling us')).toBeTruthy();
    expect(
      screen.getByText('Our moderators will look at it. Nobody is told that you reported this.'),
    ).toBeTruthy();
    expect(screen.getByText('block or mute')).toBeTruthy();
    expect(rpc).toHaveBeenCalledWith('report', {
      subject_type: 'profile',
      subject_id: 'b1',
      reason: 'harassment',
      note: 'keeps messaging me',
    });
  });

  test('shows a refused report and keeps the choice', async () => {
    const { client } = fakeClient(err('rate_limited'));
    await renderSheet(client);
    await fireEvent.press(screen.getByTestId('report-reason-spam'));
    await fireEvent.press(screen.getByTestId('report-send'));
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(screen.queryByText('Thanks for telling us')).toBeNull();
    expect(screen.getByTestId('report-reason-spam').props.accessibilityState).toMatchObject({
      checked: true,
    });
  });

  test('closed by the app after the thank-you, it starts fresh next time', async () => {
    const rpc = jest.fn(async () => ok(null));
    const client = { rpc } as unknown as Client;
    const sheet = (open: boolean) => (
      <>
        <ReportSheet
          open={open}
          onOpenChange={jest.fn()}
          client={client}
          subjectType="profile"
          subjectId="b1"
        />
        <PortalHost />
      </>
    );
    const view = await render(sheet(true));
    await fireEvent.press(screen.getByTestId('report-reason-spam'));
    await fireEvent.press(screen.getByTestId('report-send'));
    expect(await screen.findByText('Thanks for telling us')).toBeTruthy();
    await view.rerender(sheet(false));
    await view.rerender(sheet(true));
    expect(screen.queryByText('Thanks for telling us')).toBeNull();
    expect(screen.getByTestId('report-reason-spam')).toBeTruthy();
  });

  test('closing while a report sends starts fresh at the reasons next time', async () => {
    let release: (v: unknown) => void = () => undefined;
    const rpc = jest.fn(() => new Promise((r) => (release = r)));
    const client = { rpc } as unknown as Client;
    const onOpenChange = jest.fn();
    const sheet = (open: boolean) => (
      <>
        <ReportSheet
          open={open}
          onOpenChange={onOpenChange}
          client={client}
          subjectType="profile"
          subjectId="b1"
        />
        <PortalHost />
      </>
    );
    const view = await render(sheet(true));
    await fireEvent.press(screen.getByTestId('report-reason-spam'));
    await fireEvent.press(screen.getByTestId('report-send'));
    await fireEvent.press(screen.getByRole('button', { name: 'Cancel' }));
    expect(onOpenChange).toHaveBeenCalledWith(false);
    await view.rerender(sheet(false));
    await act(async () => release(ok(null)));
    await view.rerender(sheet(true));
    expect(screen.queryByText('Thanks for telling us')).toBeNull();
    expect(screen.getByTestId('report-reason-spam').props.accessibilityState).toMatchObject({
      checked: false,
    });
  });

  test('a note over the limit cannot be sent', async () => {
    const { client, rpc } = fakeClient();
    await renderSheet(client);
    await fireEvent.press(screen.getByTestId('report-reason-other'));
    await fireEvent.changeText(screen.getByTestId('report-note'), 'x'.repeat(1001));
    expect(screen.getByText('Keep it to 1000 characters.')).toBeTruthy();
    await fireEvent.press(screen.getByTestId('report-send'));
    await waitFor(() => expect(rpc).not.toHaveBeenCalled());
  });
});
