const fs = require('node:fs');
const path = require('node:path');

const { auditAll, auditSource, routeFiles } = require('../a11y/audit');

const root = path.resolve(__dirname, '..', '..');
const testing = fs.readFileSync(path.join(root, 'docs/testing.md'), 'utf8');

describe('accessibility source audit (K100)', () => {
  test('no screen or component has an unnamed or small control, or text that cannot grow', () => {
    expect(auditAll()).toEqual([]);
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

  test('a line count with no mark, and text in a fixed-height box', () => {
    expect(
      check('const x = <View className="h-10"><Text numberOfLines={1}>Hi</Text></View>;'),
    ).toEqual([
      'apps/mobile/src/x.tsx:1 text in a box with a fixed height (h-10)',
      'apps/mobile/src/x.tsx:1 numberOfLines cuts text (no a11y-allow-line-cut mark)',
    ]);
  });

  test('a line-cut mark covers its own element, on the same line or the line above', () => {
    expect(
      check(
        [
          'const x = (',
          '  <View>',
          '    <Text',
          '      // a11y-allow-line-cut: row title; the row opens the full text',
          '      numberOfLines={2}',
          '    >',
          '      Hi',
          '    </Text>',
          '    <Text numberOfLines={1} /* a11y-allow-line-cut: row place; the row opens it */>',
          '      There',
          '    </Text>',
          '  </View>',
          ');',
        ].join('\n'),
      ),
    ).toEqual([]);
  });

  test('a new unmarked line count in a file that has marked ones still fails', () => {
    const file = 'packages/events/src/components/EventList.tsx';
    const text = fs.readFileSync(path.join(root, file), 'utf8');
    expect(auditSource(file, text)).toEqual([]);
    const extra = '\nexport const Extra = () => <Text numberOfLines={1}>More</Text>;\n';
    const lines = (text + extra).split('\n').length;
    expect(auditSource(file, text + extra)).toEqual([
      `${file}:${lines - 1} numberOfLines cuts text (no a11y-allow-line-cut mark)`,
    ]);
  });

  test('a mark with no reason, or with no line count under it, fails', () => {
    expect(
      check(
        [
          '// a11y-allow-line-cut:',
          'const x = <Text numberOfLines={1}>Hi</Text>;',
          '// a11y-allow-line-cut: left behind after the line count went',
          'const y = <Text>Hi</Text>;',
        ].join('\n'),
      ),
    ).toEqual([
      'apps/mobile/src/x.tsx:1 a11y-allow-line-cut mark with no reason',
      'apps/mobile/src/x.tsx:2 numberOfLines cuts text (no a11y-allow-line-cut mark)',
      'apps/mobile/src/x.tsx:3 a11y-allow-line-cut mark with no numberOfLines on or under it',
    ]);
  });

  test('a spread on a pressable gives nothing the audit cannot read', () => {
    expect(check('const x = <Pressable {...props}><Icon /></Pressable>;')).toEqual([
      'apps/mobile/src/x.tsx:1 <Pressable> has no accessibilityRole',
      'apps/mobile/src/x.tsx:1 <Pressable> has no accessibilityLabel',
      'apps/mobile/src/x.tsx:1 <Pressable> is under 44 points',
    ]);
    // Only what is sure to be there counts: one branch of a condition isn't.
    expect(
      check(
        [
          "const named = { accessibilityRole: 'button', accessibilityLabel: l } as const;",
          'const maybe = web ? named : {};',
          'const x = <Pressable {...maybe} onPress={go} className="min-h-11 min-w-11" />;',
        ].join('\n'),
      ),
    ).toEqual([
      'apps/mobile/src/x.tsx:3 <Pressable> has no accessibilityRole',
      'apps/mobile/src/x.tsx:3 <Pressable> has no accessibilityLabel',
    ]);
  });

  test('a spread the audit can read counts: a local object, or the kit toggleA11y', () => {
    expect(
      check(
        [
          "const named = { accessibilityRole: 'button', accessibilityLabel: l } as const;",
          'const x = <Pressable {...named} onPress={go} className="min-h-11 min-w-11" />;',
          'const y = <Pressable {...toggleA11y(on)} accessibilityLabel={l} onPress={go} className="min-h-11 min-w-11" />;',
        ].join('\n'),
      ),
    ).toEqual([]);
  });

  test('Animated and other wrapped pressables are checked too', () => {
    expect(
      check(
        [
          'const AnimatedPressable = Animated.createAnimatedComponent(Pressable);',
          'const Styled = styled(TouchableOpacity)``;',
          'const a = <Animated.Pressable onPress={go} />;',
          'const b = <AnimatedPressable onPress={go} />;',
          'const c = <Styled onPress={go} />;',
          'const d = <TouchableNativeFeedback onPress={go} />;',
        ].join('\n'),
      ),
    ).toEqual(
      [
        [3, 'Animated.Pressable'],
        [4, 'AnimatedPressable'],
        [5, 'Styled'],
        [6, 'TouchableNativeFeedback'],
      ].flatMap(([line, tag]) => [
        `apps/mobile/src/x.tsx:${line} <${tag}> has no accessibilityRole`,
        `apps/mobile/src/x.tsx:${line} <${tag}> has no accessibilityLabel`,
        `apps/mobile/src/x.tsx:${line} <${tag}> is under 44 points`,
      ]),
    );
  });

  test('a pressable with only a long press still needs a role', () => {
    expect(
      check(
        'const x = <Pressable onLongPress={report} accessibilityLabel={l} className="min-h-11 min-w-11" />;',
      ),
    ).toEqual(['apps/mobile/src/x.tsx:1 <Pressable> has no accessibilityRole']);
  });

  test('hitSlop counts only for what it adds', () => {
    const named = 'accessibilityRole="button" accessibilityLabel={l} onPress={go}';
    const small = 'apps/mobile/src/x.tsx:1 <Pressable> is under 44 points';
    // 40 + 0: too small.
    expect(check(`const x = <Pressable ${named} className="h-10 w-10" hitSlop={0} />;`)).toEqual([
      small,
    ]);
    // 40 + 2 + 2 on every side: enough.
    expect(
      check(
        `const x = <Pressable ${named} className="h-10 w-10" hitSlop={{ top: 2, bottom: 2, left: 2, right: 2 }} />;`,
      ),
    ).toEqual([]);
    // Size unknown: 10 a side, as the render helper asks.
    expect(check(`const x = <Pressable ${named} hitSlop={4} />;`)).toEqual([small]);
    expect(check(`const x = <Pressable ${named} hitSlop={10} />;`)).toEqual([]);
    // A hitSlop the audit can't read counts for nothing.
    expect(check(`const x = <Pressable ${named} hitSlop={slop} />;`)).toEqual([small]);
  });

  test('a fixed height in a style holds text in a box too', () => {
    expect(check('const x = <View style={{ height: 40 }}><Text>Hi</Text></View>;')).toEqual([
      'apps/mobile/src/x.tsx:1 text in a box with a fixed height (style)',
    ]);
    expect(
      check('const x = <View style={[base, { maxHeight: 80 }]}><Text>Hi</Text></View>;'),
    ).toEqual(['apps/mobile/src/x.tsx:1 text in a box with a fixed height (style)']);
    expect(check("const x = <View style={{ height: 'auto' }}><Text>Hi</Text></View>;")).toEqual([]);
  });

  test('text nested deeper in a fixed-height box, or behind a condition, is found', () => {
    expect(check('const x = <View className="h-10"><View><Text>Hi</Text></View></View>;')).toEqual([
      'apps/mobile/src/x.tsx:1 text in a box with a fixed height (h-10)',
    ]);
    expect(
      check('const x = <View className="max-h-20">{open ? <Term k="a" /> : null}</View>;'),
    ).toEqual(['apps/mobile/src/x.tsx:1 text in a box with a fixed height (max-h-20)']);
    // Initials hidden from screen readers may sit in a fixed circle.
    expect(
      check(
        'const x = <View className="h-10 w-10"><Text importantForAccessibility="no">AB</Text></View>;',
      ),
    ).toEqual([]);
  });

  // What the source can't show is left to the render helpers, which every
  // screen test runs (tools/jest/a11y-helpers.ts; their own tests are in
  // apps/mobile/__tests__/a11y-helpers.test.tsx): a component of our own that
  // renders a pressable inside, and a height set in a style object defined
  // elsewhere.
  test('a component of our own, or a style from elsewhere, is left to the render helpers', () => {
    expect(check('const x = <Row onPress={go} />;')).toEqual([]);
    expect(check('const x = <View style={styles.box}><Text>Hi</Text></View>;')).toEqual([]);
  });

  test('a fixed-height box with only an icon is fine', () => {
    expect(
      check('const x = <View className="h-12 w-12"><Ionicons name="pencil" /></View>;'),
    ).toEqual([]);
  });
});
