// A page's profile shows its articles as Home does: in the version for the app's language.
import { ok, type Client } from '@kv/kernel';
import { setUiLanguage } from '@kv/localization';
import { act, configure, render, screen } from '@testing-library/react-native';

import { ProfilePosts } from '@/actor/ProfilePosts';

// A post's parts are hidden from screen readers (it speaks as one).
configure({ defaultIncludeHiddenElements: true });

afterEach(() => act(() => setUiLanguage('en')));

test("an article shows the headline and the language of the reader's version", async () => {
  const version = (lang: string) => ({
    headline: `Placeholder headline, ${lang} version`,
    url: `https://paper.example/${lang}`,
    published_at: '2026-12-10T12:00:00Z',
  });
  const post = {
    post_id: 'p1',
    author_actor_id: 'page1',
    author_kind: 'page',
    author_name: 'Parish Paper',
    photo_media_ids: [],
    content_language: 'lou',
    state: 'published',
    subject_type: 'article',
    subject_id: 's1',
    subject_preview: { ...version('lou'), versions: { lou: version('lou'), en: version('en') } },
    created_at: '2026-12-10T11:00:00Z',
    comment_count: 0,
    reaction_counts: {},
  };
  const client = { rpc: async () => ok([post]), view: async () => ok([]) } as unknown as Client;
  await render(<ProfilePosts client={client} id="page1" onOpenPost={jest.fn()} />);

  expect(await screen.findByText('Placeholder headline, en version')).toBeTruthy();
  expect(screen.queryByText('Placeholder headline, lou version')).toBeNull();
  expect(screen.getByTestId('feed-item').props.accessibilityLabel).toContain('in English');

  await act(async () => setUiLanguage('lou'));
  expect(screen.getByText('Placeholder headline, lou version')).toBeTruthy();
  expect(screen.queryByText('Placeholder headline, en version')).toBeNull();
  expect(screen.getByTestId('feed-item').props.accessibilityLabel).toContain('in Kouri-Vini');
});
