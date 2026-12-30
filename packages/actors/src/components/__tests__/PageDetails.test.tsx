import { openExternal } from '@kv/kernel/native';
import { fireEvent, render, screen } from '@testing-library/react-native';

import type { Actor } from '../../index';
import { PageDetails } from '../../native';

jest.mock('@kv/kernel/native', () => ({ openExternal: jest.fn(async () => ({ ok: true })) }));

const page: Actor = {
  id: 'p1',
  kind: 'page',
  name: 'Café Kréyòl',
  avatarMediaId: null,
  bio: null,
  place: null,
  languages: [],
  kvLevel: null,
  professions: [],
  description: null,
  organizationType: 'food',
  contact: { phone: '337 555 0100', website: 'https://cafe.example' },
  links: ['https://example.org/menu'],
  hours: { mon: '8-5', sun: 'Closed' },
  claimed: false,
};

describe('PageDetails', () => {
  test('shows the kind, contact, links and hours, and opens a link', async () => {
    await render(<PageDetails page={page} />);
    for (const text of ['Food', 'Phone', '337 555 0100', 'Monday', '8-5', 'Sunday', 'Closed']) {
      expect(screen.getByText(text)).toBeTruthy();
    }
    expect(screen.queryByText('Tuesday')).toBeNull();
    await fireEvent.press(screen.getByText('example.org/menu'));
    expect(openExternal).toHaveBeenCalledWith('https://example.org/menu');
  });

  test.each([
    ['https://cafe.example', 'cafe.example'],
    ['https://cafe.example/', 'cafe.example'],
    ['http://cafe.example:8080/menu/', 'cafe.example/menu'],
    ['https://video.example/watch?v=2', 'video.example/watch?v=2'],
    ['https://social.example/cafe', 'social.example/cafe'],
    // What stands before an @ is a user name, not the site.
    ['https://first.example@second.example/page', 'second.example/page'],
    ['https:\\\\first.example@second.example', 'second.example'],
    // A long address is cut to about a line, but never the site.
    [`https://cafe.example/${'a'.repeat(60)}`, `cafe.example/${'a'.repeat(18)}\u2026`],
    [`https://${'long.'.repeat(8)}example/menu`, `${'long.'.repeat(8)}example\u2026`],
  ])('a link to %s names the site it opens', async (url, shown) => {
    await render(<PageDetails page={{ ...page, contact: { website: url }, links: [url] }} />);
    const links = screen.getAllByRole('link', { name: shown });
    expect(links).toHaveLength(2);
    await fireEvent.press(links[0]!);
    expect(openExternal).toHaveBeenLastCalledWith(url);
  });

  test('shows nothing for a page with nothing to tell', async () => {
    await render(
      <PageDetails page={{ ...page, organizationType: null, contact: {}, links: [], hours: {} }} />,
    );
    expect(screen.queryByTestId('page-details')).toBeNull();
  });
});
