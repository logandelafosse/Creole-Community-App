import { err, ok, type Client } from '@kv/kernel';
import { openExternal } from '@kv/kernel/native';
import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

import { smallTouchTargets, unlabeledControls } from '../../../../../tools/jest/a11y-helpers';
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
const show = (preview: unknown = PREVIEW) =>
  render(
    <ArticlePreview
      client={{ rpc } as unknown as Client}
      postId="p1"
      subjectId="a1"
      preview={preview}
    />,
  );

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

  test('shows nothing for a preview that is not an article', async () => {
    const view = await show({ title: 'x' });
    expect(view.toJSON()).toBeNull();
  });
});

describe('sources module', () => {
  test('opens links only through openExternal, never an in-app browser', () => {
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
