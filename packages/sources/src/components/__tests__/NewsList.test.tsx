import { err, ok, type Client, type Result } from '@kv/kernel';
import { openExternal } from '@kv/kernel/native';
import { setUiLanguage } from '@kv/localization';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react-native';

import { smallTouchTargets, unlabeledControls } from '../../../../../tools/jest/a11y-helpers';
import { NewsList } from '../../native';

jest.mock('@kv/kernel/native', () => ({ openExternal: jest.fn() }));
const openLink = openExternal as jest.MockedFunction<typeof openExternal>;

// Section names are the source's data; these stand in for them.
const SECTIONS = [
  { section_code: 'news', name: 'Front Page' },
  { section_code: 'recipe', name: 'Kitchen' },
];

const row = (id: string, section: string, over: Record<string, unknown> = {}) => ({
  article_id: id,
  post_id: `post-${id}`,
  source_key: 'jou_jordi',
  headline: `Headline ${id}`,
  teaser: `Teaser ${id}`,
  author: `Writer ${id}`,
  published_at: '2026-12-10T12:00:00Z',
  image_url: `https://example.com/${id}.jpg`,
  section_code: section,
  url: `https://example.com/a/${id}`,
  next_cursor: null,
  ...over,
});

const ALL = [row('a1', 'news'), row('a2', 'recipe', { image_url: null }), row('a3', 'news')];

type Handler = (args: Record<string, unknown>) => Result<unknown>;

function fakeClient(handlers: Record<string, Handler> = {}) {
  const calls: [string, Record<string, unknown>][] = [];
  const all: Record<string, Handler> = {
    list_article_sections: () => ok(SECTIONS),
    list_articles: (args) =>
      ok(ALL.filter((r) => !args.section || r.section_code === args.section)),
    get_subscribe_url: () => ok(null),
    ...handlers,
  };
  const rpc = jest.fn(async (name: string, args: Record<string, unknown>) => {
    calls.push([name, args]);
    return all[name]?.(args) ?? ok(undefined);
  });
  return { client: { rpc } as unknown as Client, calls };
}

const articleCalls = (calls: [string, Record<string, unknown>][]) =>
  calls.filter(([name]) => name === 'list_articles').map(([, args]) => args);

afterEach(async () => {
  openLink.mockReset();
  await act(async () => setUiLanguage('en'));
});

describe('NewsList', () => {
  test('shows the lead story and the headlines, each with teaser, author and date', async () => {
    const { client } = fakeClient();
    const view = await render(<NewsList client={client} onOpenArticle={jest.fn()} />);
    await waitFor(() => expect(screen.getByTestId('news-lead')).toBeTruthy());
    expect(screen.getAllByTestId('news-row')).toHaveLength(2);
    for (const id of ['a1', 'a2', 'a3']) {
      expect(screen.getByText(`Headline ${id}`)).toBeTruthy();
      expect(screen.getByText(`Teaser ${id}`)).toBeTruthy();
    }
    expect(screen.getAllByText(/Writer a1 · December 10, 2026/)).toHaveLength(1);
    // An article with no image shows a labeled placeholder.
    expect(screen.getAllByLabelText('No photo for this article')).toHaveLength(1);
    expect(screen.getByTestId('article-image-a1')).toBeTruthy();
    expect(unlabeledControls(view.toJSON())).toEqual([]);
    expect(smallTouchTargets(view.toJSON())).toEqual([]);
  });

  test("sections show by the source's own names after All; each lists only its articles", async () => {
    const { client, calls } = fakeClient();
    await render(<NewsList client={client} onOpenArticle={jest.fn()} />);
    await waitFor(() => expect(screen.getByLabelText('Kitchen')).toBeTruthy());
    expect(screen.getByLabelText('Front Page')).toBeTruthy();
    expect(screen.getByLabelText('All').props.accessibilityState.checked).toBe(true);
    await fireEvent.press(screen.getByLabelText('Kitchen'));
    await waitFor(() => expect(screen.queryByText('Headline a1')).toBeNull());
    expect(screen.getByText('Headline a2')).toBeTruthy();
    expect(screen.queryByText('Headline a3')).toBeNull();
    expect(articleCalls(calls)).toEqual([{}, { section: 'recipe' }]);
    expect(screen.getByLabelText('Kitchen').props.accessibilityState.checked).toBe(true);
  });

  test('pressing a story opens its preview', async () => {
    const { client } = fakeClient();
    const onOpenArticle = jest.fn();
    await render(<NewsList client={client} onOpenArticle={onOpenArticle} />);
    await waitFor(() => expect(screen.getAllByTestId('news-row')).toHaveLength(2));
    await fireEvent.press(screen.getAllByTestId('news-row')[0]!);
    expect(onOpenArticle).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'a2', postId: 'post-a2' }),
    );
    await fireEvent.press(screen.getByTestId('news-lead'));
    expect(onOpenArticle).toHaveBeenLastCalledWith(expect.objectContaining({ id: 'a1' }));
  });

  test('Subscribe is hidden while no subscribe link is set', async () => {
    const { client } = fakeClient();
    await render(<NewsList client={client} onOpenArticle={jest.fn()} />);
    await waitFor(() => expect(screen.getByTestId('news-lead')).toBeTruthy());
    expect(screen.queryByText('Subscribe')).toBeNull();
  });

  test('Subscribe opens the subscribe link outside the app', async () => {
    openLink.mockResolvedValue(ok(undefined));
    const url = 'https://example.com/subscribe';
    const { client } = fakeClient({ get_subscribe_url: () => ok(url) });
    await render(<NewsList client={client} onOpenArticle={jest.fn()} />);
    await waitFor(() => expect(screen.getByText('Subscribe')).toBeTruthy());
    await fireEvent.press(screen.getByText('Subscribe'));
    expect(openLink).toHaveBeenCalledWith(url);
  });

  test('an empty section says so; a failed load offers to try again', async () => {
    let fail = true;
    const { client } = fakeClient({
      list_articles: () => (fail ? err('network') : ok([])),
    });
    await render(<NewsList client={client} onOpenArticle={jest.fn()} />);
    await waitFor(() => expect(screen.getByText('Try again')).toBeTruthy());
    fail = false;
    await fireEvent.press(screen.getByText('Try again'));
    await waitFor(() => expect(screen.getByText('No articles yet')).toBeTruthy());
  });
});

describe('NewsList in the member language', () => {
  // English placeholders stand in for every language's text.
  const version = (id: string, lang: string, over: Record<string, unknown> = {}) => ({
    headline: `Headline ${id}, ${lang} version`,
    teaser: `Teaser ${id}, ${lang} version`,
    url: `https://example.com/${lang}/${id}`,
    image_url: null,
    published_at: lang === 'lou' ? '2026-12-08T12:00:00Z' : '2026-12-10T12:00:00Z',
    section_name: null,
    ...over,
  });
  // A story first printed in `first`, whose own fields are that version's.
  const story = (id: string, first: string, ...others: string[]) => {
    const versions = Object.fromEntries([first, ...others].map((l) => [l, version(id, l)]));
    return row(id, 'news', { ...versions[first], author: null, versions });
  };
  const STORIES = [
    story('both', 'lou', 'en'),
    story('only-en', 'en'),
    story('only-lou', 'lou'),
    row('old', 'news'),
  ];
  const NAMED = [
    {
      section_code: 'recipe',
      name: 'Recipes, first name',
      names: { lou: 'Recipes, lou name', en: 'Recipes, en name' },
      position: 1,
    },
    {
      section_code: 'news',
      name: 'News, only name',
      names: { lou: 'News, lou name' },
      position: 2,
    },
    { section_code: 'music', name: 'Music, no names', position: 3 },
  ];
  const showNews = async () => {
    const fake = fakeClient({
      list_articles: () => ok(STORIES),
      list_article_sections: () => ok(NAMED),
    });
    const view = await render(<NewsList client={fake.client} onOpenArticle={jest.fn()} />);
    await waitFor(() => expect(screen.getByTestId('news-lead')).toBeTruthy());
    await waitFor(() => expect(screen.getAllByRole('radio')).toHaveLength(4));
    return { ...fake, view };
  };
  const read = (lang: 'en' | 'fr' | 'lou' | 'es') => act(async () => setUiLanguage(lang));
  const cards = () => [screen.getByTestId('news-lead'), ...screen.getAllByTestId('news-row')];
  const chips = () => screen.getAllByRole('radio').map((c) => c.props.accessibilityLabel);

  test.each([
    ['en', ['both, en', 'only-en, en', 'only-lou, lou'], [null, null, 'Kouri-Vini']],
    ['lou', ['both, lou', 'only-en, en', 'only-lou, lou'], [null, 'English', null]],
    ['fr', ['both, en', 'only-en, en', 'only-lou, lou'], ['English', 'English', 'Kouri-Vini']],
    ['es', ['both, en', 'only-en, en', 'only-lou, lou'], ['English', 'English', 'Kouri-Vini']],
  ] as const)(
    'a reader of %s sees that language, else English, else the first; a pill names another',
    async (reader, versions, pills) => {
      await showNews();
      await read(reader);
      versions.forEach((v, i) => {
        const card = within(cards()[i]!);
        expect(card.getByText(`Headline ${v} version`)).toBeTruthy();
        expect(card.getByText(`Teaser ${v} version`)).toBeTruthy();
        const pill = card.queryByTestId('language-pill', { includeHiddenElements: true });
        if (pills[i]) expect(pill).toHaveTextContent(new RegExp(`^${pills[i]}`));
        else expect(pill).toBeNull();
      });
    },
  );

  test("the date is the shown version's, and changing the language asks for nothing again", async () => {
    const { calls } = await showNews();
    const lead = () => within(screen.getByTestId('news-lead'));
    expect(lead().getByText('December 10, 2026')).toBeTruthy();
    const before = calls.length;
    await read('lou');
    expect(lead().getByText('Headline both, lou version')).toBeTruthy();
    expect(lead().getByText(/8/)).toBeTruthy();
    expect(calls).toHaveLength(before);
  });

  test("the card is read in the shown version's language, which its label names when it differs", async () => {
    const { view } = await showNews();
    const langs = () => cards().map((c) => c.props.accessibilityLanguage);
    expect(langs()).toEqual(['en', 'en', 'lou', undefined]);
    expect(cards()[0]!.props.accessibilityLabel).toBe(
      'Top story. Headline both, en version. Teaser both, en version. December 10, 2026. No photo for this article',
    );
    expect(cards()[2]!.props.accessibilityLabel).toContain('Kouri-Vini. Headline only-lou');
    await read('lou');
    expect(langs()).toEqual(['lou', 'en', 'lou', undefined]);
    expect(unlabeledControls(view.toJSON())).toEqual([]);
    expect(smallTouchTargets(view.toJSON())).toEqual([]);
  });

  test("chips keep the publisher's order and take its names in the reader's language", async () => {
    await showNews();
    expect(chips()).toEqual(['All', 'Recipes, en name', 'News, only name', 'Music, no names']);
    await read('lou');
    expect(chips().slice(1)).toEqual(['Recipes, lou name', 'News, lou name', 'Music, no names']);
    await read('fr');
    expect(chips().slice(1)).toEqual(['Recipes, en name', 'News, only name', 'Music, no names']);
  });

  test('a story from a server without versions looks as it did', async () => {
    await showNews();
    await read('lou');
    const card = cards()[3]!;
    expect(within(card).getByText('Headline old')).toBeTruthy();
    expect(within(card).queryByTestId('language-pill', { includeHiddenElements: true })).toBeNull();
    expect(card.props.accessibilityLabel).toMatch(/^Headline old\. Teaser old\. Writer old · /);
  });
});
