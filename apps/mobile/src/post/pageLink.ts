// Which addresses the publisher's page may open inside the app.
import { webLink } from '@kv/kernel';

// Punycode (RFC 3492): the ASCII form of one part of a site's name, as the web view gives it
// (café is xn--caf-dma). Hermes has no function for it.
function asciiLabel(label: string): string {
  const input = Array.from(label, (c) => c.codePointAt(0)!);
  const plain = input.filter((c) => c < 128);
  if (plain.length === input.length) return label;
  const digit = (d: number) => String.fromCharCode(d < 26 ? d + 97 : d + 22);
  let out = plain.length ? `${String.fromCharCode(...plain)}-` : '';
  let [n, delta, bias, done] = [128, 0, 72, plain.length];
  while (done < input.length) {
    const next = Math.min(...input.filter((c) => c >= n));
    delta += (next - n) * (done + 1);
    n = next;
    for (const c of input) {
      if (c < n) delta++;
      if (c !== n) continue;
      let q = delta;
      for (let k = 36; ; k += 36) {
        const t = Math.min(Math.max(k - bias, 1), 26);
        if (q < t) break;
        out += digit(t + ((q - t) % (36 - t)));
        q = Math.floor((q - t) / (36 - t));
      }
      out += digit(q);
      delta = Math.floor(delta / (done === plain.length ? 700 : 2));
      delta += Math.floor(delta / (done + 1));
      let k = 0;
      for (; delta > 455; k += 36) delta = Math.floor(delta / 35);
      bias = k + Math.floor((36 * delta) / (delta + 38));
      delta = 0;
      done++;
    }
    delta++;
    n++;
  }
  return `xn--${out}`;
}

/** The site and port of an https address, without www, in ASCII; null for anything else. */
function httpsSite(url: string): string | null {
  // webLink writes an accented letter percent-encoded, and every stray percent sign too.
  const [, site] = /^https:\/\/([^/]+)/i.exec(webLink(url)?.href ?? '') ?? [];
  if (!site) return null;
  const [, name = '', port = ''] = /^(.*?)(:\d*)?$/.exec(site) ?? [];
  const ascii = decodeURIComponent(name).normalize('NFC').split('.').map(asciiLabel).join('.');
  return ascii.replace(/^www\./, '') + (port === ':' || port === ':443' ? '' : port);
}

/** Whether the app may show this page itself: only over https. */
export const canShowInside = (url: string): boolean => httpsSite(url) !== null;

/**
 * Where a link on the page goes: `inside` for the publisher's own site (with
 * or without www), `outside` for any other web link, which opens in the
 * phone's browser, and `refused` for the rest, such as tel: or an app's scheme.
 */
export function pageLink(url: string, page: string): 'inside' | 'outside' | 'refused' {
  if (!webLink(url)) return 'refused';
  const site = httpsSite(url);
  return site !== null && site === httpsSite(page) ? 'inside' : 'outside';
}
