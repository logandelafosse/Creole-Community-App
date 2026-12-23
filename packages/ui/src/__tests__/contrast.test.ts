// WCAG AA: every text/background token pair is at least 4.5:1, and every
// non-text pair (a control's edge, an icon, a switch track) at least 3:1, in
// light and dark (WCAG 1.4.3 and 1.4.11).
// The tokens are a CommonJS Tailwind config, so require() is the way in.
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { colors, contrastPairs, nonTextPairs } = require('../../tailwind.config.js') as {
  colors: Record<string, string>;
  contrastPairs: [string, string][];
  nonTextPairs: [string, string][];
};

function luminance(hex: string): number {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}

const themed = (pairs: [string, string][]) =>
  pairs.flatMap(([fg, bg]) =>
    ['', '-dark'].map((suffix) => [`${fg}${suffix}`, `${bg}${suffix}`] as const),
  );

test.each(themed(contrastPairs))('%s on %s meets 4.5:1', (text, bg) => {
  expect(colors[text]).toMatch(/^#[0-9A-F]{6}$/i);
  expect(colors[bg]).toMatch(/^#[0-9A-F]{6}$/i);
  expect(contrast(colors[text]!, colors[bg]!)).toBeGreaterThanOrEqual(4.5);
});

test.each(themed(nonTextPairs))('%s against %s meets 3:1', (fg, bg) => {
  expect(colors[fg]).toMatch(/^#[0-9A-F]{6}$/i);
  expect(colors[bg]).toMatch(/^#[0-9A-F]{6}$/i);
  expect(contrast(colors[fg]!, colors[bg]!)).toBeGreaterThanOrEqual(3);
});

// The text pairs the kit and screens draw, beyond the base list: unselected
// chips and the header's language pill (ink on white), and the reported
// message in a case (ink on the red tint).
test.each([
  ['foreground', 'card'],
  ['foreground', 'destructive-soft'],
])('%s on %s is in the tested text pairs', (fg, bg) => {
  expect(contrastPairs).toContainEqual([fg, bg]);
});

// What the feedback screens draw: the kind and area pills on Review, the
// reference box and notes on sand, and the icons on Choose and Sent.
test.each([
  ['info-ink', 'info-soft'],
  ['foreground', 'muted'],
  ['muted-foreground', 'muted'],
  ['foreground', 'accent-soft'],
  // Your feedback: Delete on its red tint, Edit on sand, the saved line on white.
  ['destructive', 'destructive-soft'],
  ['muted-foreground', 'card'],
  // The hints in the Write and Email for a reply fields (FB13).
  ['muted-foreground', 'input'],
  // Check your screenshot: the selected action, and Remove on its red tint.
  ['selected-foreground', 'selected'],
  ['destructive', 'card'],
])('feedback text %s on %s is in the tested text pairs', (fg, bg) => {
  expect(contrastPairs).toContainEqual([fg, bg]);
});
test.each([
  ['success', 'success-soft'],
  ['muted-foreground', 'card'],
  ['primary', 'card'],
  // The alert icons after a send, and the daily limit's clock.
  ['info-ink', 'info-soft'],
  ['foreground', 'destructive-soft'],
  ['foreground', 'accent-soft'],
  // FB13: the lock beside "Only the app team sees it" on Review, the flag on
  // Choose's Report note, the back and field chevrons on white, the Add tile's
  // edge on the ground and the screenshot actions.
  ['muted-foreground', 'background'],
  ['foreground', 'muted'],
  ['foreground', 'card'],
  ['border', 'background'],
  ['border', 'card'],
  ['selected-foreground', 'selected'],
  ['destructive', 'destructive-soft'],
])('feedback non-text %s against %s is in the tested pairs', (fg, bg) => {
  expect(nonTextPairs).toContainEqual([fg, bg]);
});

// Selected states (the current tab pill, the chosen language, the selected
// segment in Tabs) are a fill the design chose, which is under 3:1 against what
// is around it in places. Each also draws an edge (issue #165), so the state
// does not rest on colour alone (WCAG 1.4.11). The edge is `foreground` where
// the fill is weak. In dark mode the gold pill already stands out from the
// dark surfaces, so its edge is the fill's own colour (`accent`).
// [edge, pill fill, surroundings, theme, what]
const selectedEdges: [string, string, string, '' | '-dark', string][] = [
  ['foreground', 'accent', 'card', '', 'the current tab pill'],
  ['foreground', 'accent', 'card', '', 'the chosen language on a card'],
  ['foreground', 'accent', 'background', '', 'the chosen language on the sand ground'],
  ['foreground', 'card', 'muted', '', 'the selected segment in Tabs'],
  ['foreground', 'card', 'muted', '-dark', 'the selected segment in Tabs'],
  ['accent', 'accent', 'card', '-dark', 'the current tab pill'],
  ['accent', 'accent', 'background', '-dark', 'the chosen language'],
];

test.each(selectedEdges)(
  'selected edge %s: %s on %s meets 3:1 %s (%s)',
  (edge, fill, around, t) => {
    const [e, f, a] = [edge, fill, around].map((n) => colors[`${n}${t}`]!) as [
      string,
      string,
      string,
    ];
    expect(contrast(e, a)).toBeGreaterThanOrEqual(3);
    // The edge need not stand out from its own fill when it is that fill.
    if (edge !== fill) expect(contrast(e, f)).toBeGreaterThanOrEqual(3);
  },
);

test('the check fails a low-contrast pair', () => {
  expect(contrast('#777777', '#888888')).toBeLessThan(4.5);
});
