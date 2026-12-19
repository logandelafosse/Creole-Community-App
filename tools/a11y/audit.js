// Source audit for the accessibility commitments (K100). It reads every
// screen and component file and flags what a render test could miss on a
// screen that has no test of its own:
// - a raw pressable with no role, no name, or a touch target under 44 points;
// - text that can't follow the phone's text size (scaling off, capped or
//   shrunk to fit);
// - text cut to a line count, unless marked as a preview with a reason;
// - text inside a box with a fixed height (a class or a style), however deep.
// The kit (packages/ui) is checked too; its controls also have render tests in
// packages/ui/src/__tests__/kit.test.tsx.
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');

const root = path.resolve(__dirname, '..', '..');

// A line count is allowed only on a preview whose whole text is one tap away
// (the row opens a screen that shows it in full), and each one is marked where
// it is cut: a comment `a11y-allow-line-cut: <reason>` on the numberOfLines
// line or the line above it. The mark covers that one element, so a new line
// count in the same file still fails; a mark with no line count under it
// fails too, so the marks stay honest.
const LINE_CUT_MARK = 'a11y-allow-line-cut:';
const LINE_CUT_REASON = /a11y-allow-line-cut:\s*(\S.{9,})/;

// Pressables by name, wherever they come from (react-native, Reanimated's
// Animated.X, gesture handler). A local wrapper made from one, such as
// `const AnimatedPressable = Animated.createAnimatedComponent(Pressable)` or
// `styled(Pressable)`, counts too (see wrappedPressables). A component of our
// own that renders a pressable inside can't be seen here; the render helpers
// (tools/jest/a11y-helpers.ts) check what it renders.
const PRESSABLES = new Set([
  'Pressable',
  'TouchableOpacity',
  'TouchableHighlight',
  'TouchableWithoutFeedback',
  'TouchableNativeFeedback',
  'RectButton',
  'BorderlessButton',
  'BaseButton',
]);
const TEXTS = new Set(['Text', 'Term', 'ShownText', 'RNText']);
const SCALING = ['allowFontScaling', 'maxFontSizeMultiplier', 'adjustsFontSizeToFit'];
const ROLE = ['accessibilityRole', 'role'];
const LABEL = ['accessibilityLabel', 'aria-label'];
// Kit helpers spread onto a pressable, and the props each always gives
// (packages/ui/src/a11y.ts; toggleA11y gives a role on every platform).
const KIT_SPREADS = { toggleA11y: ['accessibilityRole'], ariaState: [] };

// At least 44 points: min-h-11 and up, min-h-touch, min-h-button, or a fixed
// h-11 and up; the same for width, or a row that fills the width.
const TALL = /(^|[\s'"`])(min-h-(1[1-9]|[2-9]\d)|min-h-(touch|button)|h-(1[1-9]|[2-9]\d))\b/;
const WIDE =
  /(^|[\s'"`])(min-w-(1[1-9]|[2-9]\d)|min-w-touch|w-(1[1-9]|[2-9]\d)|w-full|flex-1|self-stretch)\b/;
const FIXED_HEIGHT = /(^|[\s'"`])(h|max-h)-(\d|\[)/;
// A class's size in points (Tailwind: 4 per step), for a target made up by hitSlop.
const SIZE_H = /(^|[\s'"`])(?:min-)?(?:h|size)-(\d+(?:\.5)?)\b/;
const SIZE_W = /(^|[\s'"`])(?:min-)?(?:w|size)-(\d+(?:\.5)?)\b/;
// With no size the audit can read, hitSlop must add 10 a side, as the render
// helper asks.
const MIN_SLOP = 10;

function sourceFiles() {
  const dirs = ['apps/mobile/app', 'apps/mobile/src', 'packages'];
  const out = [];
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (e.name === 'node_modules' || e.name === '__tests__') continue;
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (p.endsWith('.tsx')) out.push(p);
    }
  };
  for (const d of dirs) walk(path.join(root, d));
  return out.sort();
}

/** The names of a file's pressables: the known ones and local wrappers of one. */
function wrappedPressables(src) {
  const names = new Set(PRESSABLES);
  const mentionsPressable = (node) => {
    let hit = false;
    const look = (n) => {
      if (hit) return;
      if (ts.isIdentifier(n) && names.has(n.text)) hit = true;
      else if (ts.isPropertyAccessExpression(n) && names.has(n.name.text)) hit = true;
      // A function or JSX that uses a pressable isn't a wrapper of one.
      else if (!ts.isFunctionLike(n) && !ts.isJsxElement(n) && !ts.isJsxSelfClosingElement(n))
        ts.forEachChild(n, look);
    };
    look(node);
    return hit;
  };
  // Twice, so a wrapper of a wrapper counts.
  for (let pass = 0; pass < 2; pass++) {
    const visit = (node) => {
      if (
        ts.isVariableDeclaration(node) &&
        ts.isIdentifier(node.name) &&
        node.initializer &&
        (ts.isCallExpression(node.initializer) ||
          ts.isIdentifier(node.initializer) ||
          ts.isPropertyAccessExpression(node.initializer) ||
          ts.isTaggedTemplateExpression(node.initializer)) &&
        mentionsPressable(node.initializer)
      ) {
        names.add(node.name.text);
      }
      ts.forEachChild(node, visit);
    };
    visit(src);
  }
  return names;
}

function isPressableTag(tag, names) {
  return names.has(tag) || names.has(tag.split('.').pop());
}

/** The props a spread is sure to give, where the audit can read them; otherwise none. */
function spreadKeys(expr, src, depth = 0) {
  if (depth > 4) return new Set();
  while (
    ts.isParenthesizedExpression(expr) ||
    ts.isAsExpression(expr) ||
    ts.isSatisfiesExpression?.(expr)
  ) {
    expr = expr.expression;
  }
  if (ts.isObjectLiteralExpression(expr)) {
    const keys = new Set();
    for (const p of expr.properties) {
      if (ts.isSpreadAssignment(p)) {
        for (const k of spreadKeys(p.expression, src, depth + 1)) keys.add(k);
      } else if (p.name) {
        keys.add(ts.isStringLiteral(p.name) ? p.name.text : p.name.getText(src));
      }
    }
    return keys;
  }
  if (ts.isConditionalExpression(expr)) {
    const a = spreadKeys(expr.whenTrue, src, depth + 1);
    const b = spreadKeys(expr.whenFalse, src, depth + 1);
    return new Set([...a].filter((k) => b.has(k)));
  }
  if (ts.isCallExpression(expr) && ts.isIdentifier(expr.expression)) {
    return new Set(KIT_SPREADS[expr.expression.text] ?? []);
  }
  if (ts.isIdentifier(expr)) {
    let init = null;
    const find = (n) => {
      if (init) return;
      if (
        ts.isVariableDeclaration(n) &&
        ts.isIdentifier(n.name) &&
        n.name.text === expr.text &&
        n.initializer
      ) {
        init = n.initializer;
      } else ts.forEachChild(n, find);
    };
    find(src);
    return init ? spreadKeys(init, src, depth + 1) : new Set();
  }
  return new Set();
}

function attrsOf(node, src) {
  const attrs = {};
  const nodes = {};
  const given = new Set();
  let spread = false;
  for (const a of node.attributes.properties) {
    if (ts.isJsxSpreadAttribute(a)) {
      spread = true;
      for (const k of spreadKeys(a.expression, src)) given.add(k);
    } else if (ts.isJsxAttribute(a)) {
      const name = a.name.getText(src);
      attrs[name] = a.initializer ? a.initializer.getText(src) : 'true';
      nodes[name] = a;
    }
  }
  const has = (names) => names.some((n) => n in attrs || given.has(n));
  return { attrs, nodes, spread, has };
}

/** A number written in place, or null. */
function literalNumber(expr) {
  if (!expr) return null;
  if (ts.isJsxExpression(expr)) return literalNumber(expr.expression);
  if (ts.isParenthesizedExpression(expr)) return literalNumber(expr.expression);
  if (ts.isNumericLiteral(expr)) return Number(expr.text);
  return null;
}

/** The smallest hitSlop a side, when written in place; null when the audit can't read it. */
function slopOf(attr) {
  if (!attr || !attr.initializer) return null;
  const n = literalNumber(attr.initializer);
  if (n !== null) return n;
  const expr = ts.isJsxExpression(attr.initializer) ? attr.initializer.expression : null;
  if (expr && ts.isObjectLiteralExpression(expr)) {
    const sides = { top: 0, bottom: 0, left: 0, right: 0 };
    for (const p of expr.properties) {
      if (!ts.isPropertyAssignment(p) || !(p.name.getText() in sides)) return null;
      const v = literalNumber(p.initializer);
      if (v === null) return null;
      sides[p.name.getText()] = v;
    }
    return Math.min(...Object.values(sides));
  }
  return null;
}

/** Whether a style holds a height or maxHeight other than 'auto', anywhere in it. */
function styleHeight(attr) {
  if (!attr || !attr.initializer || !ts.isJsxExpression(attr.initializer)) return false;
  let found = false;
  const look = (n) => {
    if (found) return;
    if (
      ts.isPropertyAssignment(n) &&
      ['height', 'maxHeight'].includes(n.name.getText()) &&
      !(ts.isStringLiteral(n.initializer) && n.initializer.text === 'auto') &&
      n.initializer.getText() !== 'undefined'
    ) {
      found = true;
    } else if (!ts.isArrowFunction(n) && !ts.isFunctionExpression(n)) {
      ts.forEachChild(n, look);
    }
  };
  look(attr.initializer.expression);
  return found;
}

// Text hidden from screen readers (avatar initials) may sit in a fixed shape,
// as in the render helper; the element's accessible name carries it.
function isDecorativeText(opening, src) {
  const { attrs } = attrsOf(opening, src);
  return (
    /^["'{`]*no/.test(attrs.importantForAccessibility ?? '') ||
    attrs.accessibilityElementsHidden === 'true' ||
    attrs.accessibilityElementsHidden === '{true}'
  );
}

/** Whether readable text sits anywhere inside an element, however deep. */
function holdsText(element, src) {
  if (!ts.isJsxElement(element)) return false;
  let found = false;
  const look = (n) => {
    if (found) return;
    if (ts.isJsxText(n)) {
      if (n.getText(src).trim()) found = true;
      return;
    }
    const opening = ts.isJsxElement(n)
      ? n.openingElement
      : ts.isJsxSelfClosingElement(n)
        ? n
        : null;
    if (opening && TEXTS.has(opening.tagName.getText(src))) {
      found = !isDecorativeText(opening, src);
      return;
    }
    ts.forEachChild(n, look);
  };
  for (const c of element.children) look(c);
  return found;
}

/** Findings for one file's source text; `rel` is its path from the repo root. */
function auditSource(rel, text) {
  const src = ts.createSourceFile(rel, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const lines = text.split('\n');
  const pressables = wrappedPressables(src);
  const found = [];
  const lineOf = (node) => src.getLineAndCharacterOfPosition(node.getStart(src)).line + 1;
  const add = (node, problem) => found.push(`${rel}:${lineOf(node)} ${problem}`);
  const marksUsed = new Set();
  const visit = (node) => {
    const opening = ts.isJsxElement(node)
      ? node.openingElement
      : ts.isJsxSelfClosingElement(node)
        ? node
        : null;
    if (opening) {
      const tag = opening.tagName.getText(src);
      const { attrs, nodes, spread, has } = attrsOf(opening, src);
      const cls = attrs.className ?? '';
      if (isPressableTag(tag, pressables)) {
        // A spread the audit can't read gives nothing: role, name and size
        // must be on the element itself.
        const pressed = 'onPress' in attrs || 'onLongPress' in attrs || spread;
        if (pressed && !has(ROLE)) add(opening, `<${tag}> has no accessibilityRole`);
        if (pressed && !has(LABEL)) add(opening, `<${tag}> has no accessibilityLabel`);
        if (pressed && !targetOk(rel, cls, nodes.hitSlop))
          add(opening, `<${tag}> is under 44 points`);
      }
      for (const prop of SCALING) {
        if (prop in attrs) add(opening, `${prop} stops text following the text size`);
      }
      if ('numberOfLines' in attrs) {
        const at = lineOf(nodes.numberOfLines);
        const mark = [at, at - 1].find((l) => LINE_CUT_REASON.test(lines[l - 1] ?? ''));
        if (mark) marksUsed.add(mark);
        else add(nodes.numberOfLines, 'numberOfLines cuts text (no a11y-allow-line-cut mark)');
      }
      if (ts.isJsxElement(node) && holdsText(node, src)) {
        if (FIXED_HEIGHT.test(cls)) {
          add(
            opening,
            `text in a box with a fixed height (${cls.replace(/^["'{`]+|["'}`]+$/g, '')})`,
          );
        }
        if (styleHeight(nodes.style)) add(opening, 'text in a box with a fixed height (style)');
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(src);
  lines.forEach((l, i) => {
    if (l.includes(LINE_CUT_MARK) && !marksUsed.has(i + 1)) {
      found.push(
        `${rel}:${i + 1} ${LINE_CUT_REASON.test(l) ? 'a11y-allow-line-cut mark with no numberOfLines on or under it' : 'a11y-allow-line-cut mark with no reason'}`,
      );
    }
  });
  return found.sort(
    (a, b) => Number(a.split(':')[1].split(' ')[0]) - Number(b.split(':')[1].split(' ')[0]),
  );
}

/** Whether a pressable reaches 44 points, by its classes or a hitSlop written in place. */
function targetOk(rel, cls, slopAttr) {
  // The kit builds its classes in variables; its render tests measure them.
  if ((TALL.test(cls) && WIDE.test(cls)) || rel.startsWith('packages/ui/')) return true;
  const slop = slopOf(slopAttr);
  if (slop === null) return false;
  const h = cls.match(SIZE_H);
  const w = cls.match(SIZE_W);
  if (h && w) return Math.min(Number(h[2]), Number(w[2])) * 4 + 2 * slop >= 44;
  return slop >= MIN_SLOP;
}

/** Findings for every screen and component file. */
function auditAll() {
  return sourceFiles().flatMap((file) => {
    const rel = path.relative(root, file).split(path.sep).join('/');
    return auditSource(rel, fs.readFileSync(file, 'utf8'));
  });
}

/** Every route file under apps/mobile/app, as `app/...` (layouts and link handling left out). */
function routeFiles() {
  const base = path.join(root, 'apps/mobile/app');
  return sourceFiles()
    .filter((f) => f.startsWith(base + path.sep))
    .map((f) => 'app/' + path.relative(base, f).split(path.sep).join('/'))
    .filter((f) => !/(^|\/)_layout\.tsx$/.test(f) && !f.endsWith('+native-intent.tsx'));
}

module.exports = { auditAll, auditSource, routeFiles };
