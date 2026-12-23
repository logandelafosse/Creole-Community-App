// Decorative icons: an Ionicons glyph a screen reader could land on, outside a
// named control (which reads its own label) and outside a hidden part.
import type { JsonElement, JsonNode } from 'test-renderer';

type Props = Record<string, unknown>;

/** Hidden on the web, iOS and Android alike. */
const hidden = (p: Props) =>
  p['aria-hidden'] === true &&
  p.accessibilityElementsHidden === true &&
  p.importantForAccessibility === 'no-hide-descendants';

const isIcon = (el: JsonElement) =>
  el.type === 'Text' &&
  JSON.stringify((el.props as Props).style ?? null).includes('"fontFamily":"ionicons"');

/** How many icons a screen reader could reach as their own element. */
export function exposedIcons(el: JsonElement, covered = false): number {
  const p = el.props as Props;
  const under = covered || hidden(p) || typeof p.accessibilityLabel === 'string';
  if (isIcon(el)) return under ? 0 : 1;
  return (el.children ?? [])
    .filter((c: JsonNode): c is JsonElement => typeof c !== 'string')
    .reduce((n, c) => n + exposedIcons(c, under), 0);
}
