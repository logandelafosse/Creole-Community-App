// Design tokens live here and only here. apps/mobile/tailwind.config.js uses
// this file as a preset. Every text/background pair is tested for WCAG AA
// (4.5:1) in packages/ui/src/__tests__/contrast.test.ts.
//
// Each token has a light value and a `-dark` value; components pair them with
// the `dark:` variant, which follows the phone's appearance setting.
const colors = {
  background: '#FFFFFF',
  'background-dark': '#0F1115',
  foreground: '#14161A',
  'foreground-dark': '#F2F3F5',
  card: '#F6F7F9',
  'card-dark': '#1A1D23',
  'card-foreground': '#14161A',
  'card-foreground-dark': '#F2F3F5',
  muted: '#EEF0F3',
  'muted-dark': '#252931',
  'muted-foreground': '#4B5260',
  'muted-foreground-dark': '#B4BAC5',
  primary: '#1D4E89',
  'primary-dark': '#8AB8F0',
  'primary-foreground': '#FFFFFF',
  'primary-foreground-dark': '#0B1A2E',
  destructive: '#B42318',
  'destructive-dark': '#F49086',
  'destructive-foreground': '#FFFFFF',
  'destructive-foreground-dark': '#2A0A06',
  border: '#C9CED6',
  'border-dark': '#3A404B',
  input: '#FFFFFF',
  'input-dark': '#14171C',
  'input-foreground': '#14161A',
  'input-foreground-dark': '#F2F3F5',
};

// Text/background pairs that must meet 4.5:1, in both themes.
const contrastPairs = [
  ['foreground', 'background'],
  ['muted-foreground', 'background'],
  ['card-foreground', 'card'],
  ['muted-foreground', 'card'],
  ['muted-foreground', 'muted'],
  ['primary-foreground', 'primary'],
  ['primary', 'background'],
  ['destructive-foreground', 'destructive'],
  ['destructive', 'background'],
  ['input-foreground', 'input'],
];

/** @type {import('tailwindcss').Config} */
module.exports = {
  content: [],
  darkMode: 'media',
  theme: {
    extend: {
      colors,
      // 44 points: the smallest touch target (min-h-11 / min-w-11 also work).
      minHeight: { touch: '44px' },
      minWidth: { touch: '44px' },
    },
  },
  colors,
  contrastPairs,
};
