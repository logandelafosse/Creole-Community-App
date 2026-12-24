import { err, ok, type Client, type Result } from '@kv/kernel';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';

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
  languages: [],
  next_cursor: null,
  ...over,
});

const ALL = [
  row('b1', 'book', { title: 'Zydeco book' }),
  row('v1', 'video', { title: 'Zydeco video', image_url: null }),
  row('v2', 'video', { languages: ['louisiana_spanish'] }),
  row('l1', 'learning', { languages: ['kouri_vini', 'louisiana_french'] }),
];

type Handler = (args: Record<string, unknown>) => Result<unknown> | Promise<Result<unknown>>;

function fakeClient(handlers: Record<string, Handler> = {}) {
  const calls: [string, Record<string, unknown>][] = [];
  const all: Record<string, Handler> = {
    search_resources: ({ type, language, search }) =>
      ok(
        ALL.filter(
          (r) =>
            (!type || r.type_code === type) &&
            (!language || (r.languages as string[]).includes(String(language))) &&
            (!search || r.title.toLowerCase().includes(String(search).toLowerCase())),
        ),
      ),
    list_learning_resources: ({ language }) =>
      ok(
        ALL.filter(
          (r) =>
            r.type_code === 'learning' &&
            (!language || (r.languages as string[]).includes(String(language))),
        ),
      ),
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
    expect(screen.getByTestId('resource-image-b1', { includeHiddenElements: true })).toBeTruthy();
    expect(
      screen.getByTestId('resource-image-v1-placeholder', { includeHiddenElements: true }),
    ).toBeTruthy();
    expect(unlabeledControls(view.toJSON())).toEqual([]);
    expect(smallTouchTargets(view.toJSON())).toEqual([]);
  });

  test('each resource shows the icon of its format, on its picture or in its place', async () => {
    const rows = [
      row('b1', 'book', { image_url: null }),
      row('m1', 'music'),
      row('d1', 'learning', { url: 'https://example.com/guide.pdf', image_url: null }),
      row('w1', 'a_new_type', { image_url: null }),
    ];
    const { client } = fakeClient({ search_resources: () => ok(rows) });
    await library(client);
    await waitFor(() => expect(screen.getAllByTestId('resource-row')).toHaveLength(4));
    const icon = (id: string) => screen.getByTestId(id, { includeHiddenElements: true });
    expect(icon('resource-icon-b1-book')).toBeTruthy();
    expect(icon('resource-icon-m1-music')).toBeTruthy();
    expect(icon('resource-icon-d1-document')).toBeTruthy();
    expect(icon('resource-icon-w1-website')).toBeTruthy();
    // The type says "Books" and "Music"; only the others also need the format in words.
    expect(screen.getByLabelText('Title b1. Books. About b1')).toBeTruthy();
    expect(screen.getByLabelText('Title d1. Learning. Document. About d1')).toBeTruthy();
    expect(screen.getByLabelText('Title w1. Website. About w1')).toBeTruthy();
  });

  test("a picture that doesn't load gives way to the icon", async () => {
    const { client } = fakeClient();
    await library(client);
    const find = (id: string) => screen.queryByTestId(id, { includeHiddenElements: true });
    await waitFor(() => expect(find('resource-image-b1')).toBeTruthy());
    expect(find('resource-image-b1-placeholder')).toBeNull();
    await fireEvent(find('resource-image-b1')!, 'error');
    expect(find('resource-image-b1')).toBeNull();
    expect(find('resource-image-b1-placeholder')).toBeTruthy();
    expect(find('resource-icon-b1-book')).toBeTruthy();
    expect(find('resource-image-l1')).toBeTruthy();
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

  test('a language filter combines with the type; a row shows its languages', async () => {
    const { client, calls } = fakeClient();
    await library(client);
    await waitFor(() => expect(screen.getAllByTestId('resource-row')).toHaveLength(4));
    expect(
      screen.getByLabelText(/^Title l1\. Learning\. Kouri-Vini\. Louisiana French\./),
    ).toBeTruthy();
    expect(screen.getByLabelText('All languages').props.accessibilityState.checked).toBe(true);
    await fireEvent.press(screen.getByLabelText('Louisiana Spanish'));
    await waitFor(() => expect(screen.getAllByTestId('resource-row')).toHaveLength(1));
    expect(screen.getByText('Title v2')).toBeTruthy();
    await fireEvent.press(screen.getByLabelText('Books'));
    await waitFor(() => expect(screen.getByText('No resources match your search')).toBeTruthy());
    expect(searches(calls)).toEqual([
      {},
      { language: 'louisiana_spanish' },
      { type: 'book', language: 'louisiana_spanish' },
    ]);
    await fireEvent.press(screen.getByText('Clear search'));
    await waitFor(() => expect(screen.getAllByTestId('resource-row')).toHaveLength(4));
    expect(screen.getByLabelText('All languages').props.accessibilityState.checked).toBe(true);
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

  test('a resource opens its detail; Learn a language opens the learning list', async () => {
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

const rows = () => screen.getAllByTestId('resource-row');
const box = () => screen.getByLabelText('Search the library');
const endReached = () => act(() => screen.getByTestId('resource-list').props.onEndReached());

describe('LibraryList loading', () => {
  afterEach(() => jest.useRealTimers());

  test('the search waits for typing to pause; the search key searches at once', async () => {
    jest.useFakeTimers();
    const { client, calls } = fakeClient();
    await library(client);
    await waitFor(() => expect(rows()).toHaveLength(4));
    for (const text of ['z', 'zy', 'zyd']) await fireEvent.changeText(box(), text);
    await act(() => jest.advanceTimersByTime(299));
    expect(searches(calls)).toEqual([{}]);
    await act(() => jest.advanceTimersByTime(1));
    expect(searches(calls)).toEqual([{}, { search: 'zyd' }]);
    await waitFor(() => expect(rows()).toHaveLength(2));
    await fireEvent.changeText(box(), 'zydeco v');
    await fireEvent(box(), 'submitEditing');
    expect(searches(calls).at(-1)).toEqual({ search: 'zydeco v' });
    await waitFor(() => expect(rows()).toHaveLength(1));
    await act(() => jest.advanceTimersByTime(300));
    expect(searches(calls)).toHaveLength(3);
  });

  test("a slow older search's answer is dropped when a newer one has come back", async () => {
    let answerOld: (r: Result<unknown>) => void = () => undefined;
    const { client } = fakeClient({
      search_resources: ({ search }) =>
        search === 'video'
          ? new Promise((resolve) => (answerOld = resolve))
          : ok(ALL.filter((r) => !search || r.title.includes(String(search)))),
    });
    await library(client);
    await waitFor(() => expect(rows()).toHaveLength(4));
    await fireEvent.changeText(box(), 'video');
    await fireEvent(box(), 'submitEditing');
    await fireEvent.changeText(box(), 'book');
    await fireEvent(box(), 'submitEditing');
    await waitFor(() => expect(rows()).toHaveLength(1));
    expect(screen.getByText('Zydeco book')).toBeTruthy();
    await act(async () => answerOld(ok(ALL.filter((r) => r.type_code === 'video'))));
    expect(rows()).toHaveLength(1);
    expect(screen.getByText('Zydeco book')).toBeTruthy();
    expect(screen.queryByText('Zydeco video')).toBeNull();
  });

  test("a slow older language's answer is dropped; more loads keep the language", async () => {
    let answerOld: (r: Result<unknown>) => void = () => undefined;
    const { client, calls } = fakeClient({
      search_resources: ({ language, cursor }) =>
        language === 'kouri_vini'
          ? new Promise((resolve) => (answerOld = resolve))
          : ok(language && !cursor ? [{ ...ALL[2]!, next_cursor: 'c1' }] : ALL),
    });
    await library(client);
    await waitFor(() => expect(rows()).toHaveLength(4));
    await fireEvent.press(screen.getByLabelText('Kouri-Vini'));
    await fireEvent.press(screen.getByLabelText('Louisiana Spanish'));
    await waitFor(() => expect(rows()).toHaveLength(1));
    await act(async () => answerOld(ok([ALL[0]])));
    expect(rows()).toHaveLength(1);
    expect(screen.getByText('Title v2')).toBeTruthy();
    await endReached();
    await waitFor(() => expect(rows()).toHaveLength(4));
    expect(searches(calls).at(-1)).toEqual({ language: 'louisiana_spanish', cursor: 'c1' });
  });

  test('a language with no resources says so and offers all languages', async () => {
    const { client } = fakeClient({ search_resources: ({ language }) => ok(language ? [] : ALL) });
    await library(client);
    await waitFor(() => expect(rows()).toHaveLength(4));
    await fireEvent.press(screen.getByLabelText('Louisiana Spanish'));
    await waitFor(() => expect(screen.getByText('No resources in this language yet')).toBeTruthy());
    await fireEvent.press(screen.getAllByText('All languages').at(-1)!);
    await waitFor(() => expect(rows()).toHaveLength(4));
  });

  test('more loads from the cursor without repeats; a failed load of more offers to try again', async () => {
    let failMore = true;
    const { client, calls } = fakeClient({
      search_resources: ({ cursor }) =>
        !cursor
          ? ok([ALL[0], { ...ALL[1]!, next_cursor: 'c1' }])
          : failMore
            ? err('network')
            : ok([ALL[1], ALL[2], ALL[3]]),
    });
    await library(client);
    await waitFor(() => expect(rows()).toHaveLength(2));
    expect(screen.getByLabelText('Loading more resources')).toBeTruthy();
    await endReached();
    await waitFor(() => expect(screen.getByText('Try again')).toBeTruthy());
    expect(rows()).toHaveLength(2);
    expect(searches(calls).at(-1)).toEqual({ cursor: 'c1' });
    // The footer's retry carries on from the same cursor; the end of the list doesn't retry by itself.
    await endReached();
    expect(searches(calls)).toHaveLength(2);
    failMore = false;
    await fireEvent.press(screen.getByText('Try again'));
    await waitFor(() => expect(rows()).toHaveLength(4));
    expect(searches(calls)).toEqual([{}, { cursor: 'c1' }, { cursor: 'c1' }]);
    expect(rows().map((r) => r.props.accessibilityLabel.split('.')[0])).toEqual([
      'Zydeco book',
      'Zydeco video',
      'Title v2',
      'Title l1',
    ]);
    expect(screen.queryByText('Try again')).toBeNull();
    expect(screen.queryByLabelText('Loading more resources')).toBeNull();
  });

  test('Clear search also sets the type back to All types', async () => {
    const { client, calls } = fakeClient();
    await library(client);
    await waitFor(() => expect(rows()).toHaveLength(4));
    await fireEvent.press(screen.getByLabelText('Music'));
    await waitFor(() => expect(screen.getByText('No resources match your search')).toBeTruthy());
    await fireEvent.press(screen.getByText('Clear search'));
    await waitFor(() => expect(rows()).toHaveLength(4));
    expect(screen.getByLabelText('All types').props.accessibilityState.checked).toBe(true);
    expect(screen.getByLabelText('Music').props.accessibilityState.checked).toBe(false);
    expect(searches(calls)).toEqual([{}, { type: 'music' }, {}]);
  });
});

describe('LearningList', () => {
  test('lists the learning resources; Back leaves', async () => {
    const { client, calls } = fakeClient();
    const onBack = jest.fn();
    const view = await render(
      <LearningList client={client} onOpenResource={jest.fn()} onBack={onBack} />,
    );
    await waitFor(() => expect(screen.getAllByTestId('resource-row')).toHaveLength(1));
    expect(screen.getByText('Title l1')).toBeTruthy();
    expect(calls.map(([name]) => name)).toEqual(['list_learning_resources']);
    await fireEvent.press(screen.getByRole('button', { name: 'Back' }));
    expect(onBack).toHaveBeenCalled();
    expect(unlabeledControls(view.toJSON())).toEqual([]);
    expect(smallTouchTargets(view.toJSON())).toEqual([]);
  });

  test('filters by language, and says so when a language has none', async () => {
    const { client, calls } = fakeClient();
    await render(<LearningList client={client} onOpenResource={jest.fn()} onBack={jest.fn()} />);
    await waitFor(() => expect(screen.getAllByTestId('resource-row')).toHaveLength(1));
    await fireEvent.press(screen.getByLabelText('Louisiana Spanish'));
    await waitFor(() =>
      expect(screen.getByText('No learning resources in this language yet')).toBeTruthy(),
    );
    await fireEvent.press(screen.getByLabelText('Louisiana French'));
    await waitFor(() => expect(screen.getAllByTestId('resource-row')).toHaveLength(1));
    expect(calls.map(([, args]) => args)).toEqual([
      {},
      { language: 'louisiana_spanish' },
      { language: 'louisiana_french' },
    ]);
  });
});
