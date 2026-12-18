import { err, ok, type Client, type Result } from '@kv/kernel';
import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';

import { smallTouchTargets, unlabeledControls } from '../../../../../tools/jest/a11y-helpers';
import { LearningList, LibraryList } from '../../native';

// Titles and descriptions are Nouzòt's data; these stand in for them.
const row = (id: string, type: string, over: Record<string, unknown> = {}) => ({
  resource_id: id,
  type_code: type,
  title: `Title ${id}`,
  description: `About ${id}`,
  url: `https://example.com/r/${id}`,
  image_url: `https://example.com/${id}.jpg`,
  post_id: null,
  next_cursor: null,
  ...over,
});

const ALL = [
  row('b1', 'book', { title: 'Zydeco book' }),
  row('v1', 'video', { title: 'Zydeco video', image_url: null }),
  row('v2', 'video'),
  row('l1', 'learning'),
];

type Handler = (args: Record<string, unknown>) => Result<unknown>;

function fakeClient(handlers: Record<string, Handler> = {}) {
  const calls: [string, Record<string, unknown>][] = [];
  const all: Record<string, Handler> = {
    search_resources: ({ type, search }) =>
      ok(
        ALL.filter(
          (r) =>
            (!type || r.type_code === type) &&
            (!search || r.title.toLowerCase().includes(String(search).toLowerCase())),
        ),
      ),
    list_learning_resources: () => ok(ALL.filter((r) => r.type_code === 'learning')),
    ...handlers,
  };
  const rpc = jest.fn(async (name: string, args: Record<string, unknown>) => {
    calls.push([name, args]);
    return all[name]?.(args) ?? ok(undefined);
  });
  return { client: { rpc } as unknown as Client, calls };
}

const searches = (calls: [string, Record<string, unknown>][]) =>
  calls.filter(([name]) => name === 'search_resources').map(([, args]) => args);

const library = (client: Client, more: Partial<Parameters<typeof LibraryList>[0]> = {}) =>
  render(
    <LibraryList client={client} onOpenResource={jest.fn()} onOpenLearning={jest.fn()} {...more} />,
  );

describe('LibraryList', () => {
  test('lists resources with their type and description', async () => {
    const { client } = fakeClient();
    const view = await library(client);
    await waitFor(() => expect(screen.getAllByTestId('resource-row')).toHaveLength(4));
    expect(screen.getByText('Zydeco book')).toBeTruthy();
    expect(screen.getByText('About b1')).toBeTruthy();
    expect(screen.getAllByText('Videos').length).toBeGreaterThan(1);
    expect(screen.getByTestId('resource-image-b1')).toBeTruthy();
    expect(screen.getByTestId('resource-image-v1-placeholder')).toBeTruthy();
    expect(unlabeledControls(view.toJSON())).toEqual([]);
    expect(smallTouchTargets(view.toJSON())).toEqual([]);
  });

  test('search and type filter combine', async () => {
    const { client, calls } = fakeClient();
    await library(client);
    await waitFor(() => expect(screen.getAllByTestId('resource-row')).toHaveLength(4));
    await fireEvent.press(screen.getByLabelText('Videos'));
    await waitFor(() => expect(screen.getAllByTestId('resource-row')).toHaveLength(2));
    await fireEvent.changeText(screen.getByLabelText('Search the library'), 'zydeco');
    await waitFor(() => expect(screen.getAllByTestId('resource-row')).toHaveLength(1));
    expect(screen.getByText('Zydeco video')).toBeTruthy();
    expect(screen.queryByText('Zydeco book')).toBeNull();
    expect(searches(calls)).toEqual([{}, { type: 'video' }, { type: 'video', search: 'zydeco' }]);
    expect(screen.getByLabelText('Videos').props.accessibilityState.checked).toBe(true);
  });

  test('a search with no results says so and offers to clear it', async () => {
    const { client, calls } = fakeClient();
    await library(client);
    await fireEvent.changeText(screen.getByLabelText('Search the library'), 'nothing here');
    await fireEvent(screen.getByLabelText('Search the library'), 'submitEditing');
    await waitFor(() => expect(screen.getByText('No resources match your search')).toBeTruthy());
    await fireEvent.press(screen.getByText('Clear search'));
    await waitFor(() => expect(screen.getAllByTestId('resource-row')).toHaveLength(4));
    expect(screen.getByLabelText('Search the library').props.value).toBe('');
    expect(searches(calls).at(-1)).toEqual({});
  });

  test('a resource opens its detail; Learn Kouri-Vini opens the learning list', async () => {
    const { client } = fakeClient();
    const onOpenResource = jest.fn();
    const onOpenLearning = jest.fn();
    await library(client, { onOpenResource, onOpenLearning });
    await waitFor(() => expect(screen.getAllByTestId('resource-row')).toHaveLength(4));
    await fireEvent.press(screen.getAllByTestId('resource-row')[0]!);
    expect(onOpenResource).toHaveBeenCalledWith(expect.objectContaining({ id: 'b1' }));
    await fireEvent.press(screen.getByTestId('library-learn'));
    expect(onOpenLearning).toHaveBeenCalled();
  });

  test('an empty library says so; a failed load offers to try again', async () => {
    let fail = true;
    const { client } = fakeClient({
      search_resources: () => (fail ? err('network') : ok([])),
    });
    await library(client);
    await waitFor(() => expect(screen.getByText('Try again')).toBeTruthy());
    fail = false;
    await fireEvent.press(screen.getByText('Try again'));
    await waitFor(() => expect(screen.getByText('No resources yet')).toBeTruthy());
    expect(screen.queryByText('Clear search')).toBeNull();
  });
});

describe('LearningList', () => {
  test('lists the Kouri-Vini learning resources; Back leaves', async () => {
    const { client, calls } = fakeClient();
    const onBack = jest.fn();
    const view = await render(
      <LearningList client={client} onOpenResource={jest.fn()} onBack={onBack} />,
    );
    await waitFor(() => expect(screen.getAllByTestId('resource-row')).toHaveLength(1));
    expect(screen.getByText('Title l1')).toBeTruthy();
    expect(calls.map(([name]) => name)).toEqual(['list_learning_resources']);
    await fireEvent.press(screen.getByText('Back'));
    expect(onBack).toHaveBeenCalled();
    expect(unlabeledControls(view.toJSON())).toEqual([]);
    expect(smallTouchTargets(view.toJSON())).toEqual([]);
  });
});
