// WCAG AA: every text/background token pair is at least 4.5:1, in light and dark.
// The tokens are a CommonJS Tailwind config, so require() is the way in.
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { colors, contrastPairs } = require('../../tailwind.config.js') as {
  colors: Record<string, string>;
  contrastPairs: [string, string][];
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

const cases = contrastPairs.flatMap(([text, bg]) =>
  ['', '-dark'].map((suffix) => [`${text}${suffix}`, `${bg}${suffix}`] as const),
);

test.each(cases)('%s on %s meets 4.5:1', (text, bg) => {
  expect(colors[text]).toMatch(/^#[0-9A-F]{6}$/i);
  expect(colors[bg]).toMatch(/^#[0-9A-F]{6}$/i);
  expect(contrast(colors[text]!, colors[bg]!)).toBeGreaterThanOrEqual(4.5);
});

test('the check fails a low-contrast pair', () => {
  expect(contrast('#777777', '#888888')).toBeLessThan(4.5);
});
