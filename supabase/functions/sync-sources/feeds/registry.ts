// The feed adapters, by the name a feed's row gives. A new publisher's feed uses `rss`; add
// an adapter only where a site needs rules of its own.

import { jouJordi } from './jou_jordi.ts';
import { type FeedAdapter, rss } from './rss.ts';

export const ADAPTERS = { rss, jou_jordi: jouJordi } satisfies Record<string, FeedAdapter>;

export type AdapterName = keyof typeof ADAPTERS;

export const isAdapter = (name: unknown): name is AdapterName =>
  typeof name === 'string' && Object.hasOwn(ADAPTERS, name);
