// Pure helpers for the member tool (tested in tools/__tests__/member.test.js).

/**
 * Who can use the app. Each has a phone of their own, and stays signed in between runs. Any other
 * name is somebody new, on a phone that has never opened the app.
 */
export const CAST = {
  ann: { name: 'Ann Member', about: 'a member' },
  ben: { name: 'Ben Member', about: 'another member' },
  cora: { name: 'Cora Organizer', about: 'a member, to make groups and events with' },
  mo: { name: 'Mo Moderator', about: 'a moderator', role: 'moderator' },
  ada: { name: 'Ada Admin', about: 'an admin', role: 'admin' },
};

/** What a person can do, with what each needs. */
export const VERBS = {
  open: { needs: 1, use: 'open /route', what: 'Opens a screen as a link does, with a full load' },
  go: { needs: 1, use: 'go /route', what: 'Goes to a screen without a reload' },
  back: { needs: 0, use: 'back', what: 'Presses the phone or browser Back' },
  reload: { needs: 0, use: 'reload', what: 'Closes and opens the app again' },
  look: { needs: 0, use: 'look [all]', what: 'Shows the screen again; `all` leaves nothing out' },
  tap: { needs: 1, use: 'tap <target>', what: 'Taps once' },
  twice: { needs: 1, use: 'twice <target>', what: 'Taps twice fast, as an impatient person does' },
  hold: { needs: 1, use: 'hold <target>', what: 'Presses and holds' },
  fill: { needs: 2, use: 'fill <target> "text"', what: 'Replaces the text of a field' },
  photo: { needs: 1, use: 'photo <target>', what: 'Taps, and picks a photo made for the test' },
  scroll: { needs: 0, use: 'scroll [down|up|<target>]', what: 'Scrolls' },
  wait: { needs: 1, use: 'wait <seconds|"text">', what: 'Waits for a time or for a text' },
  offline: { needs: 0, use: 'offline', what: 'Loses the connection' },
  slow: { needs: 0, use: 'slow', what: 'Answers from the server take 4 seconds' },
  lose: {
    needs: 1,
    use: 'lose <call>',
    what: 'The next answer of that call gets lost, after the server did it',
  },
  online: { needs: 0, use: 'online', what: 'Ends offline, slow and lose' },
  shot: { needs: 1, use: 'shot <name>', what: 'Saves a picture of the screen, for evidence' },
  dark: { needs: 0, use: 'dark', what: 'Switches the phone to dark mode; `light` goes back' },
  light: { needs: 0, use: 'light', what: 'Switches the phone to light mode' },
};

/**
 * The settings the app is built with. What is set here wins over the shell and over every env file,
 * so that it can't be built for a hosted project.
 */
export function buildEnv(shell, local) {
  return {
    ...shell,
    EXPO_PUBLIC_FAKE_ACCOUNT: '0',
    EXPO_PUBLIC_SENTRY_DSN: '',
    ...local,
    EXPO_NO_TELEMETRY: '1',
    CI: '1',
  };
}

/** Whether a stack that is up belongs to somebody else: this tool didn't start it. */
export function isTheirs(up, running) {
  return up && (running ? Boolean(running.theirs) : true);
}

/** `tap` "button:Save@2" as { role, name, nth }; "#compose-send" as { testId }. */
export function target(text) {
  const [, rest, nth] = /^([^]*?)(?:@(\d+))?$/.exec(text);
  const at = nth ? Number(nth) - 1 : null;
  if (rest.startsWith('#')) return { testId: rest.slice(1), nth: at };
  const role =
    /^(button|link|tab|switch|checkbox|radio|textbox|menuitem|image|heading):([^]+)$/.exec(rest);
  if (role) return { role: role[1] === 'image' ? 'img' : role[1], name: role[2], nth: at };
  return { name: rest, nth: at };
}

/** One call to the server as { kind, name }, or null for a file of the app itself. */
export function callOf(url) {
  const { pathname } = new URL(url);
  const rest = /^\/rest\/v1\/(?:rpc\/)?([\w-]+)/.exec(pathname);
  if (rest) return { kind: 'data', name: rest[1] };
  const other = /^\/(auth|storage|functions)\/v1\/(.*)$/.exec(pathname);
  if (!other) return null;
  const parts = other[2].split('/');
  // Without the ids in a photo's address.
  const name = other[1] === 'storage' ? parts.slice(0, 3).join('/') : parts[0];
  return { kind: other[1], name: `${other[1]}/${name}` };
}

/** The calls since the last step, as "get_feed, get_gate x3". The same one again is worth a look. */
export function tally(names) {
  const counts = new Map();
  for (const name of names) counts.set(name, (counts.get(name) ?? 0) + 1);
  return [...counts].map(([name, n]) => (n > 1 ? `${name} x${n}` : name)).join(', ');
}

/** A screen's text without the characters that draw icons, which say nothing here. */
export function readable(text) {
  return text
    .replace(/[\uE000-\uF8FF]/g, '')
    .replace(/[ \t]+$/gm, '')
    .replace(/: {2,}/g, ': ');
}

/** A screen's text cut to a size that is quick to read. */
export function cut(text, limit = 5000) {
  if (text.length <= limit) return text;
  const end = text.lastIndexOf('\n', limit);
  const kept = text.slice(0, end > 0 ? end : limit);
  return `${kept}\n… ${text.slice(kept.length).split('\n').length - 1} more lines: use "look all"`;
}

/** The help text. */
export function usage() {
  const people = Object.entries(CAST).map(([id, p]) => `  ${id.padEnd(6)}${p.name}, ${p.about}`);
  const verbs = Object.values(VERBS).map((v) => `  ${v.use.padEnd(28)}${v.what}`);
  return [
    'Uses the real app like a member, against a real server on this machine.',
    '',
    '  npm run member -- start [--app <checkout>] [--fresh]   the server, the app and the people',
    '  npm run member -- doctor                               is it ready, and which code is it?',
    '  npm run member -- <who> <verb> …                       what one person does; prints what they see',
    '  npm run member -- join <who> [moderator|admin]         one more person, already signed up',
    '  npm run member -- sql "select …"                       looks in the database',
    '  npm run member -- deliver                              runs the timed jobs now, not in a minute',
    '  npm run member -- stop                                 ends it; pictures stay',
    '',
    'Who:',
    ...people,
    '  new…  Somebody new: any other name, such as new1. The invite code is LOCAL-INVITE,',
    '        and `npm run member -- code <email>` reads the code that was mailed.',
    '',
    'Verbs:',
    ...verbs,
    '',
    'A target is what the person reads ("Save"), a kind and a name ("button:Save"), or a test ID',
    '("#compose-send"). Where several match, add which one: "Save@2".',
  ].join('\n');
}
