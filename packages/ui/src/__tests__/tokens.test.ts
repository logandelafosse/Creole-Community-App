import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { color, fonts, softShadow, softShadowUp } from '../tokens';

// eslint-disable-next-line @typescript-eslint/no-require-imports
const { colors } = require('../../tailwind.config.js') as { colors: Record<string, string> };

describe('design tokens', () => {
  test('color() reads a token in light and dark', () => {
    expect(color('background')).toBe(colors.background);
    expect(color('background', 'dark')).toBe(colors['background-dark']);
    expect(color('accent', null)).toBe(colors.accent);
  });

  test('an unknown token throws, so a typo fails loudly', () => {
    expect(() => color('sparkle')).toThrow('Unknown colour token: sparkle');
  });

  test('every colour token has a dark value', () => {
    const light = Object.keys(colors).filter((name) => !name.endsWith('-dark'));
    expect(light.filter((name) => !(`${name}-dark` in colors))).toEqual([]);
  });

  test('fonts name the loaded font files', () => {
    expect(fonts).toEqual({
      body: 'AtkinsonHyperlegible_400Regular',
      bodyBold: 'AtkinsonHyperlegible_700Bold',
      heading: 'BricolageGrotesque_700Bold',
    });
  });

  test('the shadows are tinted with the ink, not the old sand brown', () => {
    expect(softShadow.boxShadow).toContain('rgba(27, 36, 68, 0.10)');
    expect(softShadowUp.boxShadow).toContain('rgba(27, 36, 68, 0.10)');
  });

  test('the language switch repeats the same shadow (it cannot import the kit)', () => {
    const source = readFileSync(
      join(__dirname, '../../../localization/src/components/LanguageSwitch.tsx'),
      'utf8',
    );
    expect(source).toContain(softShadow.boxShadow);
  });

  test('the soft shadow is one CSS box-shadow', () => {
    expect(softShadow.boxShadow).toMatch(/^0px 6px 18px rgba\(/);
  });
});
