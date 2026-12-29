import { err, ok, type Client } from '@kv/kernel';
import { openExternal } from '@kv/kernel/native';
import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

import { smallTouchTargets, unlabeledControls } from '../../../../../tools/jest/a11y-helpers';
import { articleFromPreview, pickVersion } from '../../index';
import { ArticlePreview } from '../../native';

jest.mock('@kv/kernel/native', () => ({ openExternal: jest.fn() }));
const openLink = openExternal as jest.MockedFunction<typeof openExternal>;

const PREVIEW = {
  headline: 'Headline',
  teaser: 'A teaser.',
  author: 'A Writer',
  published_at: '2026-12-10T12:00:00Z',
  section: 'recipe',
  url: 'https://example.com/a/1',
};

// The section's name is the source's data; this one stands in for it.
const rpc = async () => ok([{ section_code: 'recipe', name: 'Kitchen' }]);
const show = (more: object = {}, props: object = {}) => {
  const article = articleFromPreview('p1', 'a1', { ...PREVIEW, ...more })!;
  return render(
    <ArticlePreview
      client={{ rpc } as unknown as Client}
      article={article}
      shown={pickVersion(article, 'en')}
      onLanguage={onLanguage}
      publisher="Parish Paper"
      {...props}
    />,
  );
};
const onLanguage = jest.fn();

afterEach(() => openLink.mockReset());

describe('ArticlePreview', () => {
  test("shows the article with its section by the source's own name", async () => {
    const view = await show();
    await waitFor(() => expect(screen.getByText('Kitchen')).toBeTruthy());
    expect(screen.getByText('Headline')).toBeTruthy();
    expect(screen.getByText('A teaser.')).toBeTruthy();
    expect(screen.getByText(/A Writer · December 10, 2026/)).toBeTruthy();
    expect(unlabeledControls(view.toJSON())).toEqual([]);
    expect(smallTouchTargets(view.toJSON())).toEqual([]);
  });

  test("Read article opens the article's link in the phone's browser", async () => {
    openLink.mockResolvedValue(ok(undefined));
    await show();
    await fireEvent.press(screen.getByText('Read article'));
    expect(openLink).toHaveBeenCalledWith('https://example.com/a/1');
  });

  test('says so when the link cannot be opened', async () => {
    openLink.mockResolvedValue(err('open_failed'));
    await show();
    await fireEvent.press(screen.getByText('Read article'));
    await waitFor(() => expect(screen.getByText('The link could not be opened.')).toBeTruthy());
  });

  test('an article with no image shows a labeled placeholder', async () => {
    await show();
    expect(screen.getByLabelText('No photo for this article')).toBeTruthy();
  });

  test('where the app can show the page, Read article asks for it and opens no browser', async () => {
    const onRead = jest.fn();
    await show({}, { onRead });
    await fireEvent.press(screen.getByText('Read article'));
    expect(onRead).toHaveBeenCalledTimes(1);
    expect(openLink).not.toHaveBeenCalled();
  });

  test('a story in two languages has a switch, Kouri-Vini first', async () => {
    const { headline, url, published_at } = PREVIEW;
    const version = { headline, url, published_at };
    await show({
      versions: { en: version, lou: { ...version, url: 'https://example.com/lou/1' } },
    });
    const radios = screen.getAllByRole('radio');
    expect(radios.map((r) => r.props.accessibilityLabel)).toEqual(['Kouri-Vini', 'English']);
    expect(radios[1]).toBeChecked();
    await fireEvent.press(radios[0]!);
    expect(onLanguage).toHaveBeenCalledWith('lou');
  });

  test('a withdrawn story says so and has no page to open', async () => {
    await show({ withdrawn: true });
    expect(screen.getByText("This article is no longer on Parish Paper's site.")).toBeTruthy();
    expect(screen.queryByText('Read article')).toBeNull();
  });
});

describe('sources module', () => {
  // Changed on 2026-12-28. Articles used to open only in the phone's browser. Logan: "I don't
  // want the user to have to leave the app to read Jou Jordi, but I do want them to get the page
  // views." The app now shows the publisher's live page, in one file of its own
  // (apps/mobile/src/post/ArticlePage.tsx; ESLint keeps it to that one). This module still
  // shows no web page: it says which article to read, and opens other links outside the app.
  test('shows no web page itself, and opens links only through openExternal', () => {
    const files = (dir: string): string[] =>
      readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
        e.name === '__tests__'
          ? []
          : e.isDirectory()
            ? files(path.join(dir, e.name))
            : [path.join(dir, e.name)],
      );
    const src = files(path.join(__dirname, '..', '..'));
    expect(src.length).toBeGreaterThan(3);
    for (const f of src) {
      const text = readFileSync(f, 'utf8');
      expect(text).not.toMatch(/expo-web-browser|WebBrowser|react-native-webview|Linking/);
    }
  });
});
