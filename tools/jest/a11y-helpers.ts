import { StyleSheet } from 'react-native';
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
    p.accessibilityElementsHidden === true ||
    isIcon(el)
  );
}

// An icon is a glyph in an icon font (@expo/vector-icons draws a Text with
// scaling off). It sits in a fixed shape on purpose; the control around it
// carries the name.
function isIcon(el: JsonElement): boolean {
  if (el.type !== 'Text') return false;
  const styles = [(el.props as Props).style].flat(Infinity) as ({ fontFamily?: string } | null)[];
  return styles.some((st) =>
    /^(ionicons|material|feather|fontawesome|entypo|antdesign)/i.test(st?.fontFamily ?? ''),
  );
}

// FlashList's row container (ViewHolderCollection): a box styled only with the
// size, offset and opacity FlashList computes, whose children are all its row
// holders (ViewHolder: an `index` prop, placed absolutely). Any other box with
// a fixed height is still checked.
const FLASH_LIST_ROWS_STYLE = new Set(['width', 'height', 'marginTop', 'marginLeft', 'opacity']);
function isFlashListRows(el: JsonElement): boolean {
  const style = StyleSheet.flatten((el.props as Props).style as never) as
    Record<string, unknown> | undefined;
  const kids = (el.children ?? []).filter((c: JsonNode): c is JsonElement => typeof c !== 'string');
  return (
    !!style &&
    Object.keys(style).every((k) => FLASH_LIST_ROWS_STYLE.has(k)) &&
    kids.length > 0 &&
    kids.length === (el.children ?? []).length &&
    kids.every((c) => {
      const p = c.props as { index?: unknown; style?: unknown };
      const st = StyleSheet.flatten(p.style as never) as { position?: string } | undefined;
      return typeof p.index === 'number' && st?.position === 'absolute';
    })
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
    if (isText && p.allowFontScaling === false && !isIcon(el))
      risks.push('font scaling turned off');
    if (isText && p.maxFontSizeMultiplier !== undefined) risks.push('font scaling capped');
    if (isText && p.numberOfLines !== undefined) risks.push('text cut to a line count');
    if (holdsText && /(^|\s)(h|max-h)-(\d|\[)/.test(cls)) risks.push(`fixed height "${cls}"`);
    const style = StyleSheet.flatten(p.style as never) as
      { height?: unknown; maxHeight?: unknown } | undefined;
    // FlashList's own row container sizes itself from what it measured and
    // places each row absolutely inside it, so its height follows the rows.
    if (
      holdsText &&
      !isFlashListRows(el) &&
      style &&
      (style.height !== undefined || style.maxHeight !== undefined)
    ) {
      risks.push('fixed height style');
    }
  }
  return risks;
}

/**
 * The screen checks in one call (K100): every control named and at least 44
 * points, and no text that can't grow. Line counts are left to the source
 * audit (tools/a11y/audit.js), which allows marked previews.
 */
export function expectAccessible(tree: JsonElement | JsonElement[] | null): void {
  expect(unlabeledControls(tree).map((el) => el.props)).toEqual([]);
  expect(smallTouchTargets(tree).map((el) => el.props.accessibilityLabel ?? el.type)).toEqual([]);
  expect(clippingRisks(tree).filter((risk) => risk !== 'text cut to a line count')).toEqual([]);
}
