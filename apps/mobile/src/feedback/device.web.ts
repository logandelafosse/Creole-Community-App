// The browser and system for feedback on web, read from the user agent. No
// expo-device here: its web build brings a whole user-agent parser for this.

const BROWSERS: [string, RegExp][] = [
  ['Edge', /Edg(?:A|iOS)?\/(\d+)/],
  ['Samsung Internet', /SamsungBrowser\/(\d+)/],
  ['Opera', /OPR\/(\d+)/],
  ['Firefox', /(?:Firefox|FxiOS)\/(\d+)/],
  ['Chrome', /(?:Chrome|CriOS)\/(\d+)/],
  ['Safari', /Version\/(\d+)[\d.]* (?:Mobile\/\S+ )?Safari\//],
];

function system(ua: string): string | null {
  const ios = /(?:iPhone|iPad|iPod).*? OS (\d+)(?:_(\d+))?/.exec(ua);
  if (ios) return `iOS ${ios[1]}${ios[2] ? `.${ios[2]}` : ''}`;
  const android = /Android (\d+(?:\.\d+)?)/.exec(ua);
  if (android) return `Android ${android[1]}`;
  if (/Windows NT/.test(ua)) return 'Windows';
  if (/CrOS/.test(ua)) return 'ChromeOS';
  if (/Mac OS X/.test(ua)) return 'macOS';
  if (/Linux/.test(ua)) return 'Linux';
  return null;
}

export function phoneDetails(
  ua: string = typeof navigator === 'undefined' ? '' : navigator.userAgent,
): { browser: string; os: string } | null {
  const os = system(ua);
  for (const [name, pattern] of BROWSERS) {
    const m = pattern.exec(ua);
    if (m && os) return { browser: `${name} ${m[1]}`, os };
  }
  return null;
}
