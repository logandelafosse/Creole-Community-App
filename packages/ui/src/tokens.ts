// Token values for code that can't take a class name, such as navigation
// options. Class names stay the first choice (docs/design/README.md).
// The tokens are a CommonJS Tailwind config, so require() is the way in.
// eslint-disable-next-line @typescript-eslint/no-require-imports
const config = require('../tailwind.config.js') as {
  colors: Record<string, string>;
  fontFamily: Record<'body' | 'body-bold' | 'heading', [string]>;
};

/** A colour token in light or dark: color('accent', 'dark'). */
export function color(name: string, scheme: 'light' | 'dark' | null | undefined = 'light'): string {
  const value = config.colors[scheme === 'dark' ? `${name}-dark` : name];
  if (!value) throw new Error(`Unknown colour token: ${name}`);
  return value;
}

export const fonts = {
  body: config.fontFamily.body[0],
  bodyBold: config.fontFamily['body-bold'][0],
  heading: config.fontFamily.heading[0],
};

// One soft shadow for cards, rows and secondary controls. NativeWind can't map
// a CSS box-shadow, so components pass it as a style; React Native draws
// boxShadow on iOS, Android and web. The tint is the navy ink (foreground),
// so shadows read cool on the lavender and sand of the iris theme.
export const softShadow = { boxShadow: '0px 6px 18px rgba(27, 36, 68, 0.10)' } as const;

/** The same shadow cast upward, for a bar at the bottom of the screen (the tab bar). */
export const softShadowUp = { boxShadow: '0px -4px 18px rgba(27, 36, 68, 0.10)' } as const;
