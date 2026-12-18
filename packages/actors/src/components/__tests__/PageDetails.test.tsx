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
    await fireEvent.press(screen.getByText('https://example.org/menu'));
    expect(openExternal).toHaveBeenCalledWith('https://example.org/menu');
  });

  test('shows nothing for a page with nothing to tell', async () => {
    await render(
      <PageDetails page={{ ...page, organizationType: null, contact: {}, links: [], hours: {} }} />,
    );
    expect(screen.queryByTestId('page-details')).toBeNull();
  });
});
