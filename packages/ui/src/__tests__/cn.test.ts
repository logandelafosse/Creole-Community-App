import { cn } from '../cn';

// eslint-disable-next-line @typescript-eslint/no-require-imports
const config = require('../../tailwind.config.js') as {
  theme: { extend: { fontSize: Record<string, unknown> } };
};

// The type scale's names (text-body, text-display...) are font sizes, not
// colours. tailwind-merge has to know that, or a colour class after one, such
// as a Text tone, drops the size and every line falls back to 14px.
describe('cn', () => {
  test.each(['caption', 'label', 'body', 'title', 'heading', 'display'])(
    'keeps text-%s beside a text colour',
    (size) => {
      expect(cn(`font-heading text-${size}`, 'text-foreground dark:text-foreground-dark')).toBe(
        `font-heading text-${size} text-foreground dark:text-foreground-dark`,
      );
    },
  );

  test('the list covers every size in the type scale', () => {
    for (const size of Object.keys(config.theme.extend.fontSize)) {
      expect(cn(`text-${size}`, 'text-foreground')).toBe(`text-${size} text-foreground`);
    }
  });

  test('a later size still replaces an earlier one', () => {
    expect(cn('text-body', 'text-caption')).toBe('text-caption');
  });

  test('a later colour still replaces an earlier one', () => {
    expect(cn('text-foreground', 'text-primary')).toBe('text-primary');
  });
});
