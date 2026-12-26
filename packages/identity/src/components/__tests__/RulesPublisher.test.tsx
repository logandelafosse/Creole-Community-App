import { err, ok, type Client, type Result } from '@kv/kernel';
import { fireEvent, render, screen } from '@testing-library/react-native';

import { smallTouchTargets, unlabeledControls } from '../../../../../tools/jest/a11y-helpers';
import { RulesPublisher } from '../../native';

type Handlers = Record<string, (args: Record<string, unknown>) => Result<unknown>>;

function fakeClient(handlers: Handlers) {
  const rpc = jest.fn(async (name: string, args: Record<string, unknown>) => {
    const handler = handlers[name];
    return handler ? handler(args) : err('not_found');
  });
  return { client: { rpc } as unknown as Client, rpc };
}

const current = (version: number, body: string) =>
  ok([{ version, body, body_lang: 'en', accepted: true }]);

test('shows the current version and publishes an edited body after a confirm', async () => {
  let version = 3;
  const { client, rpc } = fakeClient({
    get_rules: () => current(version, 'Old rules'),
    publish_rules: () => {
      version = 4;
      return ok(4);
    },
  });
  const onPublished = jest.fn();
  const view = await render(<RulesPublisher client={client} onPublished={onPublished} />);
  expect(await screen.findByText('Current version: 3')).toBeTruthy();
  expect(rpc).toHaveBeenCalledWith('get_rules', { lang: 'en' });
  expect(screen.getByLabelText('Rules in English').props.value).toBe('Old rules');
  expect(unlabeledControls(view.toJSON() as never)).toEqual([]);
  expect(smallTouchTargets(view.toJSON() as never)).toEqual([]);

  await fireEvent.changeText(screen.getByLabelText('Rules in English'), 'New rules\nLine two');
  await fireEvent.press(screen.getByRole('button', { name: 'Publish as version 4' }));
  expect(rpc).not.toHaveBeenCalledWith('publish_rules', expect.anything());
  expect(onPublished).not.toHaveBeenCalled();
  expect(screen.getByText(/Every member must accept them again/)).toBeTruthy();
  await fireEvent.press(screen.getByRole('button', { name: 'Yes, publish' }));
  expect(rpc).toHaveBeenCalledWith('publish_rules', { body_en: 'New rules\nLine two' });
  expect(await screen.findByText('Version 4 is published.')).toBeTruthy();
  expect(await screen.findByText('Current version: 4')).toBeTruthy();
  expect(onPublished).toHaveBeenCalledTimes(1);
});

test('cannot publish an empty or unchanged body, and shows a refusal', async () => {
  const { client } = fakeClient({
    get_rules: () => current(1, 'Same'),
    publish_rules: () => err('forbidden'),
  });
  const onPublished = jest.fn();
  await render(<RulesPublisher client={client} onPublished={onPublished} />);
  const publish = await screen.findByRole('button', { name: 'Publish as version 2' });
  expect(publish.props.accessibilityState?.disabled).toBe(true);
  await fireEvent.changeText(screen.getByLabelText('Rules in English'), '   ');
  expect(
    screen.getByRole('button', { name: 'Publish as version 2' }).props.accessibilityState?.disabled,
  ).toBe(true);
  await fireEvent.changeText(screen.getByLabelText('Rules in English'), 'Changed');
  await fireEvent.press(screen.getByRole('button', { name: 'Publish as version 2' }));
  await fireEvent.press(screen.getByRole('button', { name: 'Yes, publish' }));
  expect(await screen.findByRole('alert')).toBeTruthy();
  expect(onPublished).not.toHaveBeenCalled();
});
