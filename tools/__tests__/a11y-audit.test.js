const fs = require('node:fs');
const path = require('node:path');

const { auditAll, auditSource, routeFiles, PREVIEWS } = require('../a11y/audit');

const root = path.resolve(__dirname, '..', '..');
const testing = fs.readFileSync(path.join(root, 'docs/testing.md'), 'utf8');

describe('accessibility source audit (K100)', () => {
  test('no screen or component has an unnamed or small control, or text that cannot grow', () => {
    expect(auditAll()).toEqual([]);
  });

  test('every listed preview still cuts text, so the list stays honest', () => {
    for (const file of Object.keys(PREVIEWS)) {
      expect(fs.readFileSync(path.join(root, file), 'utf8')).toMatch(/numberOfLines/);
    }
  });

  test('every route has a row in the checklist in docs/testing.md, and no row is stale', () => {
    const section = testing.split('## Accessibility checklist')[1] ?? '';
    const rows = [...section.matchAll(/^\| `(app\/[^`]+)`/gm)].map((m) => m[1]);
    expect(rows.length).toBeGreaterThan(0);
    expect([...rows].sort()).toEqual([...routeFiles()].sort());
  });
});

describe('the audit catches bad code', () => {
  const check = (code) => auditSource('apps/mobile/src/x.tsx', code);

  test('a pressable with no role, no name and no size', () => {
    expect(check('const x = <Pressable onPress={go}><Icon /></Pressable>;')).toEqual([
      'apps/mobile/src/x.tsx:1 <Pressable> has no accessibilityRole',
      'apps/mobile/src/x.tsx:1 <Pressable> has no accessibilityLabel',
      'apps/mobile/src/x.tsx:1 <Pressable> is under 44 points',
    ]);
  });

  test('a named, 44-point button passes; so does a smaller one with hitSlop', () => {
    expect(
      check(
        'const x = <Pressable accessibilityRole="button" accessibilityLabel={l} onPress={go} className="min-h-11 min-w-11" />;',
      ),
    ).toEqual([]);
    expect(
      check(
        'const x = <Pressable accessibilityRole="button" accessibilityLabel={l} onPress={go} className="h-10 w-10" hitSlop={4} />;',
      ),
    ).toEqual([]);
  });

  test('text that cannot follow the text size', () => {
    expect(
      check('const x = <Text allowFontScaling={false} maxFontSizeMultiplier={1.2}>Hi</Text>;'),
    ).toEqual([
      'apps/mobile/src/x.tsx:1 allowFontScaling stops text following the text size',
      'apps/mobile/src/x.tsx:1 maxFontSizeMultiplier stops text following the text size',
    ]);
  });

  test('a line count outside the listed previews, and text in a fixed-height box', () => {
    expect(
      check('const x = <View className="h-10"><Text numberOfLines={1}>Hi</Text></View>;'),
    ).toEqual([
      'apps/mobile/src/x.tsx:1 text in a box with a fixed height (h-10)',
      'apps/mobile/src/x.tsx:1 numberOfLines cuts text (not a listed preview)',
    ]);
    expect(
      auditSource(
        'packages/events/src/components/EventList.tsx',
        'const x = <Text numberOfLines={2}>Hi</Text>;',
      ),
    ).toEqual([]);
  });

  test('a fixed-height box with only an icon is fine', () => {
    expect(
      check('const x = <View className="h-12 w-12"><Ionicons name="pencil" /></View>;'),
    ).toEqual([]);
  });
});
