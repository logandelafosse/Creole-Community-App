// Source audit for the accessibility commitments (K100). It reads every
// screen and component file and flags what a render test could miss on a
// screen that has no test of its own:
// - a raw pressable with no role, no name, or a touch target under 44 points;
// - text that can't follow the phone's text size (scaling off, capped or
//   shrunk to fit);
// - text cut to a line count, unless PREVIEWS lists it with a reason;
// - text inside a box with a fixed height.
// The kit (packages/ui) is checked too; its controls also have render tests in
// packages/ui/src/__tests__/kit.test.tsx.
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');

const root = path.resolve(__dirname, '..', '..');

// Line counts allowed on purpose: a preview whose whole text is one tap away
// (the row opens a screen that shows it in full) and whose screen-reader name
// carries the full text. Keyed by file, then a short reason.
const PREVIEWS = {
  'packages/library/src/components/ResourceList.tsx':
    'resource row: title and summary; the resource screen shows them in full',
  'packages/events/src/components/EventList.tsx':
    'event row: title and place; the event screen shows them in full',
  'packages/sources/src/components/NewsList.tsx':
    'news row: title and summary; the article preview shows them in full',
  'packages/content/src/components/LinkPreviewCard.tsx':
    'link card: page title and site; the link opens the page itself',
  'packages/groups/src/components/GroupSummary.tsx':
    'group row (only when it opens the group): description; the group page shows it in full',
};

const PRESSABLES = new Set([
  'Pressable',
  'TouchableOpacity',
  'TouchableHighlight',
  'TouchableWithoutFeedback',
]);
const TEXTS = new Set(['Text', 'Term', 'ShownText', 'RNText']);
const SCALING = ['allowFontScaling', 'maxFontSizeMultiplier', 'adjustsFontSizeToFit'];

// At least 44 points: min-h-11 and up, min-h-touch, min-h-button, or a fixed
// h-11 and up; the same for width, or a row that fills the width.
const TALL = /(^|[\s'"`])(min-h-(1[1-9]|[2-9]\d)|min-h-(touch|button)|h-(1[1-9]|[2-9]\d))\b/;
const WIDE =
  /(^|[\s'"`])(min-w-(1[1-9]|[2-9]\d)|min-w-touch|w-(1[1-9]|[2-9]\d)|w-full|flex-1|self-stretch)\b/;
const FIXED_HEIGHT = /(^|[\s'"`])(h|max-h)-(\d|\[)/;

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

function attrsOf(node, src) {
  const attrs = {};
  let spread = false;
  for (const a of node.attributes.properties) {
    if (ts.isJsxSpreadAttribute(a)) spread = true;
    else if (ts.isJsxAttribute(a)) {
      attrs[a.name.getText(src)] = a.initializer ? a.initializer.getText(src) : 'true';
    }
  }
  return { attrs, spread };
}

function childTags(element, src) {
  if (!ts.isJsxElement(element)) return [];
  return element.children.flatMap((c) => {
    if (ts.isJsxElement(c)) return [c.openingElement.tagName.getText(src)];
    if (ts.isJsxSelfClosingElement(c)) return [c.tagName.getText(src)];
    if (ts.isJsxText(c) && c.getText(src).trim()) return ['#text'];
    return [];
  });
}

/** Findings for one file's source text; `rel` is its path from the repo root. */
function auditSource(rel, text) {
  const src = ts.createSourceFile(rel, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const found = [];
  const add = (node, problem) => {
    const line = src.getLineAndCharacterOfPosition(node.getStart(src)).line + 1;
    found.push(`${rel}:${line} ${problem}`);
  };
  const visit = (node) => {
    const opening = ts.isJsxElement(node)
      ? node.openingElement
      : ts.isJsxSelfClosingElement(node)
        ? node
        : null;
    if (opening) {
      const tag = opening.tagName.getText(src);
      const { attrs, spread } = attrsOf(opening, src);
      const cls = attrs.className ?? '';
      if (PRESSABLES.has(tag)) {
        const pressed = 'onPress' in attrs || 'onLongPress' in attrs || spread;
        if ('onPress' in attrs && !('accessibilityRole' in attrs) && !('role' in attrs) && !spread)
          add(opening, `<${tag}> has no accessibilityRole`);
        if (pressed && !('accessibilityLabel' in attrs) && !('aria-label' in attrs) && !spread)
          add(opening, `<${tag}> has no accessibilityLabel`);
        // The kit builds its classes in variables; its render tests measure them.
        const big = (TALL.test(cls) && WIDE.test(cls)) || rel.startsWith('packages/ui/');
        if (pressed && !big && !('hitSlop' in attrs)) add(opening, `<${tag}> is under 44 points`);
      }
      for (const prop of SCALING) {
        if (prop in attrs) add(opening, `${prop} stops text following the text size`);
      }
      if ('numberOfLines' in attrs && !PREVIEWS[rel]) {
        add(opening, 'numberOfLines cuts text (not a listed preview)');
      }
      if (FIXED_HEIGHT.test(cls) && ts.isJsxElement(node)) {
        const kids = childTags(node, src);
        if (kids.some((k) => TEXTS.has(k) || k === '#text')) {
          add(
            opening,
            `text in a box with a fixed height (${cls.replace(/^["'{`]+|["'}`]+$/g, '')})`,
          );
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(src);
  return found;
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

module.exports = { auditAll, auditSource, routeFiles, PREVIEWS };
