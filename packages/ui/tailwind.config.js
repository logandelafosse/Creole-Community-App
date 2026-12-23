// Design tokens live here and only here. apps/mobile/tailwind.config.js uses
// this file as a preset. Every text/background pair is tested for WCAG AA
// (4.5:1) in packages/ui/src/__tests__/contrast.test.ts.
//
// The values come from the approved design (docs/design/README.md): rounded
// white cards on a warm sand ground, pill controls, Creole flag colours as
// small accents. The design is light only; the `-dark` values are ours.
//
// Each token has a light value and a `-dark` value; components pair them with
// the `dark:` variant, which follows the phone's appearance setting.
const colors = {
  background: '#FBF3E2',
  'background-dark': '#14182A',
  foreground: '#1B2444',
  'foreground-dark': '#F6EEDC',
  card: '#FFFFFF',
  'card-dark': '#1F2439',
  'card-foreground': '#1B2444',
  'card-foreground-dark': '#F6EEDC',
  muted: '#F3E7CD',
  'muted-dark': '#2A3049',
  'muted-foreground': '#4A5064',
  'muted-foreground-dark': '#C4C7D6',
  primary: '#6A35B8',
  'primary-dark': '#C3A8F5',
  'primary-foreground': '#FFFFFF',
  'primary-foreground-dark': '#24104F',
  accent: '#F7C233',
  'accent-dark': '#F7C233',
  'accent-foreground': '#1B2444',
  'accent-foreground-dark': '#1B2444',
  'accent-soft': '#FDECB4',
  'accent-soft-dark': '#4A3E14',
  success: '#2E7D4F',
  'success-dark': '#7DCB9E',
  'success-foreground': '#FFFFFF',
  'success-foreground-dark': '#0F2A1C',
  'success-soft': '#DBEEDF',
  'success-soft-dark': '#1D3A2B',
  'success-ink': '#124A2E',
  'success-ink-dark': '#BFE8CF',
  'info-soft': '#EDE4FB',
  'info-soft-dark': '#35285F',
  'info-ink': '#4E2289',
  'info-ink-dark': '#DFD1FA',
  destructive: '#A8201A',
  'destructive-dark': '#F4A097',
  'destructive-foreground': '#FFFFFF',
  'destructive-foreground-dark': '#2A0A06',
  'destructive-soft': '#FBE1DA',
  'destructive-soft-dark': '#4A1F1C',
  selected: '#1B2444',
  'selected-dark': '#F6EEDC',
  'selected-foreground': '#FFFFFF',
  'selected-foreground-dark': '#14182A',
  // Text inputs keep a visible edge; nothing else has a border.
  border: '#8F8468',
  'border-dark': '#8A8FA6',
  input: '#FFFFFF',
  'input-dark': '#1F2439',
  'input-foreground': '#1B2444',
  'input-foreground-dark': '#F6EEDC',
};

// Text/background pairs that must meet 4.5:1, in both themes.
const contrastPairs = [
  ['foreground', 'background'],
  ['muted-foreground', 'background'],
  ['card-foreground', 'card'],
  ['muted-foreground', 'card'],
  ['foreground', 'muted'],
  ['muted-foreground', 'muted'],
  ['primary-foreground', 'primary'],
  ['primary', 'background'],
  ['primary', 'card'],
  ['accent-foreground', 'accent'],
  ['foreground', 'accent-soft'],
  ['success-foreground', 'success'],
  ['success-ink', 'success-soft'],
  ['info-ink', 'info-soft'],
  ['destructive-foreground', 'destructive'],
  ['destructive', 'background'],
  ['destructive', 'card'],
  ['destructive', 'destructive-soft'],
  ['selected-foreground', 'selected'],
  ['input-foreground', 'input'],
  ['foreground', 'card'],
  ['foreground', 'destructive-soft'],
  // A field's hint (placeholder), as on feedback's Write and Email for a reply.
  ['muted-foreground', 'input'],
];

// Non-text pairs that must meet 3:1 (WCAG 1.4.11), in both themes: a text
// field's edge, an error edge, the switch track off and on, a selected chip,
// and icons on their buttons. Selected states that fall short are listed in
// contrast.test.ts as known gaps.
const nonTextPairs = [
  ['border', 'input'],
  ['border', 'card'],
  ['border', 'background'],
  ['destructive', 'input'],
  ['muted-foreground', 'card'],
  ['primary', 'card'],
  ['selected', 'card'],
  ['selected', 'background'],
  ['foreground', 'card'],
  ['accent-foreground', 'accent'],
  ['destructive', 'destructive-soft'],
  // The check on "Thanks. The team has it." (feedback).
  ['success', 'success-soft'],
  // Feedback screenshots: the Add icon on the ground, the eye on "Look for
  // anything private", and the selected Cover or Crop action.
  ['foreground', 'background'],
  ['foreground', 'accent-soft'],
  ['selected-foreground', 'selected'],
  // The icons on a send that did not go through: offline and signed out on
  // blue, "It didn't go through" on red (feedback).
  ['info-ink', 'info-soft'],
  ['foreground', 'destructive-soft'],
  // Feedback (FB13): the lock on Review's "Only the app team sees it" and the
  // flag on Choose's Report note.
  ['muted-foreground', 'background'],
  ['foreground', 'muted'],
];

// Each weight is its own font file, so a family name picks the weight.
// apps/mobile loads these files (src/fonts.ts).
const fontFamily = {
  body: ['AtkinsonHyperlegible_400Regular'],
  'body-bold': ['AtkinsonHyperlegible_700Bold'],
  heading: ['BricolageGrotesque_700Bold'],
};

/** @type {import('tailwindcss').Config} */
module.exports = {
  content: [],
  darkMode: 'media',
  theme: {
    extend: {
      colors,
      fontFamily,
      fontSize: {
        caption: ['15px', '21px'],
        label: ['16px', '22px'],
        body: ['17px', '25px'],
        title: ['19px', '24px'],
        heading: ['21px', '26px'],
        display: ['32px', '37px'],
      },
      borderRadius: { row: '22px', card: '26px', sheet: '30px' },
      // 44 points: the smallest touch target (min-h-11 / min-w-11 also work).
      minHeight: { touch: '44px', button: '48px' },
      minWidth: { touch: '44px' },
    },
  },
  colors,
  contrastPairs,
  nonTextPairs,
  fontFamily,
};
