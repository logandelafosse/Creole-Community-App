// Which addresses stay in the app, for a publisher with an accented name. The web view
// may give the site's name in either form.
import { pageLink } from '@/post/pageLink';

// Placeholder names. The second of each pair is what `new URL(...).host` gives in Node.
const PAIRS = [
  ['café.example', 'xn--caf-dma.example'],
  ['x-ж.example', 'xn--x--rlc.example'],
  ['жжж.example', 'xn--f1aaa.example'],
  ['a.café-жз.example', 'a.xn--caf--dpa581cha.example'],
  ['例え.example', 'xn--r8jz45g.example'],
  ['x🎻y.example', 'xn--xy-u862a.example'],
] as const;

test('the sample names are what a browser writes', () => {
  for (const [name, ascii] of PAIRS) expect(new URL(`https://${name}/`).host).toBe(ascii);
});

test.each(PAIRS)('%s and %s are one site, both ways', (name, ascii) => {
  const [n, a] = [`https://${name}/1`, `https://www.${ascii}/2`];
  expect(pageLink(a, n)).toBe('inside');
  expect(pageLink(n, a)).toBe('inside');
  expect(pageLink(`https://${encodeURIComponent(name)}/3`, a)).toBe('inside');
  // As two characters, a letter and its accent.
  expect(pageLink(`https://${name.normalize('NFD').toUpperCase()}/4`, a)).toBe('inside');
});

test('a name that only looks alike is another site', () => {
  const page = 'https://café.example/';
  for (const url of [
    'https://cafe.example/',
    'https://xn--caf-dma.example.evil.example/',
    'https://xn--caf-dmb.example/',
    'https://café.example%2F.evil.example/',
    'https://cafė.example/',
  ])
    expect(pageLink(url, page)).toBe('outside');
  // Half of a character pair names no site.
  expect(pageLink('https://caf\uD83C.example/', page)).toBe('refused');
});
