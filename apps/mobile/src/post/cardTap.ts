// A tap on a post's card opens an article's page at once; a notification or a link never
// does, so that it can't count as a page view. The tap is kept here, not in the address,
// because anyone can write an address.
import { router } from 'expo-router';

let tapped: string | null = null;

export function openFromCard(postId: string): void {
  tapped = postId;
  router.push(`/post/${postId}`);
}

/** Whether a card's tap is opening this post. Good until `clearTap`, when its screen is up. */
export const isTapped = (postId: string): boolean => tapped === postId;

export function clearTap(): void {
  tapped = null;
}
