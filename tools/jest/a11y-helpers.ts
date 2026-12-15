import type { JsonElement, JsonNode } from 'test-renderer';

type Props = Record<string, unknown>;

export function hostElements(node: JsonElement | JsonElement[] | null): JsonElement[] {
  if (!node) return [];
  const list = Array.isArray(node) ? node : [node];
  return list.flatMap((el) => [
    el,
    ...hostElements(
      (el.children ?? []).filter((c: JsonNode): c is JsonElement => typeof c !== 'string'),
    ),
  ]);
}

function textOf(el: JsonElement): string {
  return (el.children ?? [])
    .map((c: JsonNode) => (typeof c === 'string' ? c : textOf(c)))
    .join('')
    .trim();
}

const CONTROL_ROLES = new Set(['button', 'link', 'tab', 'checkbox', 'switch', 'radio', 'menuitem']);

export function isControl(el: JsonElement): boolean {
  const p = el.props as Props;
  return (
    CONTROL_ROLES.has(String(p.accessibilityRole ?? p.role ?? '')) ||
    typeof p.onClick === 'function' ||
    (el.type === 'TextInput' && p.editable !== false)
  );
}

/** Controls that a screen reader could not name. */
export function unlabeledControls(tree: JsonElement | JsonElement[] | null): JsonElement[] {
  return hostElements(tree).filter((el) => {
    if (!isControl(el)) return false;
    const p = el.props as Props;
    const label = String(p.accessibilityLabel ?? p['aria-label'] ?? '').trim();
    return label === '' && (el.type === 'TextInput' || textOf(el) === '');
  });
}

const MIN_H = /(^|\s)(min-h-(1[1-9]|[2-9]\d)|min-h-touch|min-h-button)(\s|$)/;
const MIN_W = /(^|\s)(min-w-(1[1-9]|[2-9]\d)|min-w-touch)(\s|$)/;

/** Pressables smaller than 44 points (min-h-11/min-w-11, or a hitSlop that makes up the rest). */
export function smallTouchTargets(tree: JsonElement | JsonElement[] | null): JsonElement[] {
  return hostElements(tree).filter((el) => {
    const p = el.props as Props;
    if (!isControl(el) || el.type === 'TextInput') return false;
    const cls = String(p.className ?? '');
    const slop = p.hitSlop as number | { top?: number; bottom?: number } | undefined;
    const slopOk = typeof slop === 'number' ? slop >= 10 : !!slop && (slop.top ?? 0) >= 10;
    return (
      !(MIN_H.test(cls) && (MIN_W.test(cls) || /(^|\s)(flex-1|w-full)(\s|$)/.test(cls))) && !slopOk
    );
  });
}

// Decorative text hidden from screen readers (avatar initials) may sit in a
// fixed shape; the element's accessible name carries the information.
function isDecorative(el: JsonElement): boolean {
  const p = el.props as Props;
  return (
    String(p.importantForAccessibility ?? '').startsWith('no') ||
    p.accessibilityElementsHidden === true
  );
}

/** Text and text containers that could clip at large text sizes. */
export function clippingRisks(tree: JsonElement | JsonElement[] | null): string[] {
  const risks: string[] = [];
  for (const el of hostElements(tree)) {
    const p = el.props as Props;
    const cls = String(p.className ?? '');
    const isText = el.type === 'Text';
    const holdsText = hostElements(el).some((c) => c.type === 'Text' && !isDecorative(c));
    if (isText && p.allowFontScaling === false) risks.push('font scaling turned off');
    if (isText && p.maxFontSizeMultiplier !== undefined) risks.push('font scaling capped');
    if (isText && p.numberOfLines !== undefined) risks.push('text cut to a line count');
    if (holdsText && /(^|\s)(h|max-h)-(\d|\[)/.test(cls)) risks.push(`fixed height "${cls}"`);
    const style = p.style as { height?: unknown; maxHeight?: unknown } | undefined;
    if (holdsText && style && (style.height !== undefined || style.maxHeight !== undefined)) {
      risks.push('fixed height style');
    }
  }
  return risks;
}
