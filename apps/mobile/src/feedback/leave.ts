// Leaving the feedback screens once an item is sent. Write keeps what the
// member typed while it stays in the stack, so Back, or another "Check before
// sending", could show the sent text or send it twice. These take every
// feedback screen off the top of the root stack; the screen the member came
// from (Settings, or sign-in for a visitor) stays under the next one.
import { router, type Href } from 'expo-router';

type Route = { name: string };

const inFeedback = (route: Route) =>
  route.name === 'feedback' || route.name.startsWith('feedback/');

/** How many routes on top of the stack belong to the feedback screens. */
function feedbackOnTop(routes: readonly Route[]): number {
  let n = 0;
  while (n < routes.length && inFeedback(routes[routes.length - 1 - n]!)) n += 1;
  return n;
}

/**
 * Opens href in place of the feedback screens. push keeps the screen below
 * (Sent over Settings, so Back goes there); replace takes its place too (Done
 * on Sent, which opens Settings or the start fresh).
 */
export function leaveFeedback(
  href: Href,
  routes: readonly Route[] | undefined,
  mode: 'push' | 'replace',
): void {
  const all = routes ?? [];
  const flow = feedbackOnTop(all);
  if (flow < all.length) {
    if (flow > 0) router.dismiss(flow);
    if (mode === 'push') router.push(href);
    else router.replace(href);
    return;
  }
  // Opened at a feedback screen (a link, or a reload on the web): nothing to keep below.
  if (flow > 1) router.dismissAll();
  router.replace(href);
}
