// Jou Jòrdi's feeds (Squarespace): one per section and language, 20 items to a page.

import { ok } from '../../_shared/result.ts';
import { type FeedAdapter, rss } from './rss.ts';

export const jouJordi: FeedAdapter = {
  // Their site takes `&offset=<ms>` and answers with the items published before it.
  paged: true,
  read: (xml) => {
    const parsed = rss.read(xml);
    if (!parsed.ok) return parsed;
    // Their feeds name the editor on everyone's pieces, so no author is sent.
    const items = parsed.value.items.map(({ author: _author, ...item }) => item);
    return ok({ ...parsed.value, items });
  },
};
