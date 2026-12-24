import { err, ok, type Client, type Result } from '@kv/kernel';
import { openExternal } from '@kv/kernel/native';
import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

import { smallTouchTargets, unlabeledControls } from '../../../../../tools/jest/a11y-helpers';
import { ResourceDetail } from '../../native';

jest.mock('@kv/kernel/native', () => ({ openExternal: jest.fn() }));
const openLink = openExternal as jest.MockedFunction<typeof openExternal>;

const ROW = {
  resource_id: 'r1',
  type_code: 'learning',
  title: 'A title',
  description: 'A description.',
  url: 'https://example.com/r/1',
  image_url: null,
  post_id: null,
  languages: ['louisiana_french', 'a_new_one'],
};

const show = (result: Result<unknown> = ok([ROW]), onBack = jest.fn()) => {
  const rpc = jest.fn(async () => result);
  const client = { rpc } as unknown as Client;
  return { rpc, view: render(<ResourceDetail client={client} resourceId="r1" onBack={onBack} />) };
};

afterEach(() => openLink.mockReset());

describe('ResourceDetail', () => {
  test('shows the resource with its type and description', async () => {
    const { rpc, view } = show();
    await waitFor(() => expect(screen.getByText('A title')).toBeTruthy());
    expect(rpc).toHaveBeenCalledWith('get_resource', { resource: 'r1' });
    expect(screen.getByText('Learning')).toBeTruthy();
    expect(screen.getByText('Louisiana French')).toBeTruthy();
    expect(screen.getByText('A description.')).toBeTruthy();
    expect(screen.getByRole('image', { name: 'Website' })).toBeTruthy();
    const json = (await view).toJSON();
    expect(unlabeledControls(json)).toEqual([]);
    expect(smallTouchTargets(json)).toEqual([]);
  });

  test('its picture says what the resource is', async () => {
    show(ok([{ ...ROW, type_code: 'video', image_url: 'https://example.com/i.jpg' }]));
    await waitFor(() => expect(screen.getByRole('image', { name: 'Video' })).toBeTruthy());
    expect(screen.getByTestId('resource-image-r1')).toBeTruthy();
  });

  test("Open resource opens its link in the phone's browser", async () => {
    openLink.mockResolvedValue(ok(undefined));
    show();
    await waitFor(() => expect(screen.getByText('Open resource')).toBeTruthy());
    await fireEvent.press(screen.getByText('Open resource'));
    expect(openLink).toHaveBeenCalledWith('https://example.com/r/1');
  });

  test('says so when the link cannot be opened', async () => {
    openLink.mockResolvedValue(err('open_failed'));
    show();
    await waitFor(() => expect(screen.getByText('Open resource')).toBeTruthy());
    await fireEvent.press(screen.getByText('Open resource'));
    await waitFor(() => expect(screen.getByText('The link could not be opened.')).toBeTruthy());
  });

  test('a resource that is gone says so; Back leaves', async () => {
    const onBack = jest.fn();
    show(ok([]), onBack);
    await waitFor(() =>
      expect(screen.getByText("We couldn't find that. It may have been removed.")).toBeTruthy(),
    );
    await fireEvent.press(screen.getByRole('button', { name: 'Back' }));
    expect(onBack).toHaveBeenCalled();
  });
});

describe('library module', () => {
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
      expect(readFileSync(f, 'utf8')).not.toMatch(
        /expo-web-browser|WebBrowser|react-native-webview|Linking/,
      );
    }
  });
});
