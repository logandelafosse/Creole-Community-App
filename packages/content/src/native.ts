// Content: React Native entry (module-owned components).
import type { Client, Result, ShareOutcome } from '@kv/kernel';
import { shareUrl } from '@kv/kernel/native';

import { shareLink } from './index';

export { CommentItem, type CommentItemProps } from './components/CommentItem';
export { ageText, FeedItem, type FeedItemAuthor, type FeedItemProps } from './components/FeedItem';
export { LanguagePill } from './components/LanguagePill';
export { LinkPreviewCard, type LinkPreviewCardProps } from './components/LinkPreviewCard';

/**
 * Shares a post outside the app: the share sheet with its link (on the web,
 * the browser's sheet or a copied link). Refuses a post in a private group,
 * or one that is gone, as shareLink does, before anything opens.
 */
export async function shareOut(client: Client, postId: string): Promise<Result<ShareOutcome>> {
  const link = await shareLink(client, postId);
  return link.ok ? shareUrl(link.value) : link;
}
