import { err, ok, type Client, type Result } from '@kv/kernel';
import { fireEvent, render, screen } from '@testing-library/react-native';

import { smallTouchTargets, unlabeledControls } from '../../../../../tools/jest/a11y-helpers';
import { WordFilterEditor } from '../../native';

type Handlers = Record<string, (args: Record<string, unknown>) => Result<unknown>>;

function fakeClient(handlers: Handlers) {
  const rpc = jest.fn(async (name: string, args: Record<string, unknown>) => {
    const handler = handlers[name];
    return handler ? handler(args) : err('not_found');
  });
  return { client: { rpc } as unknown as Client, rpc };
}

const term = (t: string, list: string) => ({ term: t, list, version: 1, created_at: 't' });

test('lists both lists and adds a term to one', async () => {
  let terms = [term('aa', 'block'), term('bb', 'hold')];
  const { client, rpc } = fakeClient({
    list_word_filter: () => ok(terms),
    update_word_filter: () => {
      terms = [...terms, term('cc', 'block')];
      return ok(1);
    },
  });
  const view = await render(<WordFilterEditor client={client} />);
  expect(await screen.findByText('aa')).toBeTruthy();
  expect(screen.getByText('bb')).toBeTruthy();
  expect(unlabeledControls(view.toJSON() as never)).toEqual([]);
  expect(smallTouchTargets(view.toJSON() as never)).toEqual([]);

  await fireEvent.changeText(screen.getByLabelText('New term'), ' cc ');
  await fireEvent.press(screen.getByRole('button', { name: 'Add to the block list' }));
  expect(rpc).toHaveBeenCalledWith('update_word_filter', { patch: { block: ['cc'] } });
  expect(await screen.findByText('The word filter is saved.')).toBeTruthy();
  expect(await screen.findByText('cc')).toBeTruthy();
  expect(screen.getByLabelText('New term').props.value).toBe('');
});

test('removes a term after a confirm, and moves one to the other list', async () => {
  const { client, rpc } = fakeClient({
    list_word_filter: () => ok([term('aa', 'block'), term('bb', 'hold')]),
    update_word_filter: () => ok(1),
  });
  await render(<WordFilterEditor client={client} />);
  await fireEvent.changeText(await screen.findByLabelText('New term'), 'kept');
  await fireEvent.press(await screen.findByRole('button', { name: 'Remove aa' }));
  expect(rpc).not.toHaveBeenCalledWith('update_word_filter', expect.anything());
  await fireEvent.press(screen.getByRole('button', { name: 'Yes, remove' }));
  expect(rpc).toHaveBeenCalledWith('update_word_filter', { patch: { remove: ['aa'] } });

  await fireEvent.press(await screen.findByRole('button', { name: 'Move bb to the block list' }));
  expect(rpc).toHaveBeenCalledWith('update_word_filter', { patch: { block: ['bb'] } });
  // A move or remove from a row leaves the new-term input alone.
  expect(await screen.findByDisplayValue('kept')).toBeTruthy();
});

test('shows a refusal', async () => {
  const { client } = fakeClient({
    list_word_filter: () => ok([]),
    update_word_filter: () => err('invalid'),
  });
  await render(<WordFilterEditor client={client} />);
  expect(await screen.findByText('No terms yet.')).toBeTruthy();
  await fireEvent.changeText(screen.getByLabelText('New term'), 'dd');
  await fireEvent.press(screen.getByRole('button', { name: 'Add to the hold list' }));
  expect(await screen.findByRole('alert')).toBeTruthy();
});
