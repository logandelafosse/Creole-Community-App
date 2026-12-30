// Whether what a person wrote holds something that identifies someone who uses
// the app. Feedback becomes a public issue with the words as written, never
// rewritten, so a text that names somebody is refused and goes back to its
// writer, who takes the name out.
//
// It looks for ways to reach a person (an email address, a phone number, an @name, a
// profile on a social network), codes and ids of the app, the writer's own name, and
// the names other members go by. It can miss: a first name alone, a name
// spelled another way, "the woman who runs the Friday table". So the app also
// asks the writer to leave people out before they send.
//
// The answer is yes or no. It never says what was found or whose name it was:
// that would tell the sender who is a member.

/** Names to look for (api.feedback_names): the writer's own, and every other member's. */
export interface Names {
  own: string | null;
  others: readonly string[];
}

export const NO_NAMES: Names = { own: null, others: [] };

// Ways to reach a person, and the app's own ids ---------------------------------------------

const PATTERNS: readonly RegExp[] = [
  // An email address.
  /[^\s@]{1,64}@[^\s@]{1,255}\.[^\s@]{2,}/u,
  // An @name. "@5pm" isn't one.
  /(?<![\p{L}\p{N}_])@\p{L}[\p{L}\p{N}_.-]+/u,
  // A profile, or a chat with someone.
  /\b(?:facebook|fb|instagram|tiktok|twitter|x|threads|linkedin|snapchat|bsky|youtube)\.(?:com|net|app|me)\/(?:in\/|profile\/|add\/|channel\/)?[@\w.-]+/iu,
  /\b(?:wa|t|m|fb|discord|signal)\.(?:me|gg)\/\S+/iu,
  // An id of the app, as in a link to a member's profile.
  /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/iu,
  // A member code (0080), and a join code (0007), which would let anybody in.
  /(?<![\p{L}\p{N}])M-[2-9A-HJKMNP-Z]{5}(?![\p{L}\p{N}])/iu,
  /(?<![\p{L}\p{N}])[2-9A-HJ-NP-Z]{5}-[2-9A-HJ-NP-Z]{5}(?![\p{L}\p{N}])/u,
  /(?<![\p{L}\p{N}])(?=[a-z-]*[2-9])(?=[2-9-]*[a-z])[2-9a-hj-np-z]{5}-?[2-9a-hj-np-z]{5}(?![\p{L}\p{N}])/iu,
];

const PHONES: readonly RegExp[] = [
  // North America, with or without the 1, and a local number of seven digits.
  /(?<![\p{L}\p{N}.])(?:\+?1[ .-]?)?\(?\d{3}\)?[ .-]{0,2}\d{3}[ .-]?\d{4}(?![\p{L}\p{N}])/u,
  /(?<![\p{L}\p{N}.-])\d{3}[ .-]\d{4}(?![\p{L}\p{N}-])/u,
  // France, and any number written with its country's code.
  /(?<![\p{L}\p{N}.])0\d(?:[ .-]?\d{2}){4}(?![\p{L}\p{N}])/u,
  /\+\d(?:[ .()-]{0,2}\d){7,14}(?![\p{L}\p{N}])/u,
];

/** Dates look like phone numbers to the patterns above. */
const DATE = /\b\d{4}-\d{2}-\d{2}\b/g;

const reaches = (text: string) =>
  PATTERNS.some((p) => p.test(text)) || PHONES.some((p) => p.test(text.replace(DATE, ' date ')));

// Names -------------------------------------------------------------------------------------

/**
 * Words that a report needs and that some people also go by. As somebody
 * else's name they never count. As the writer's own they count only when written like a
 * name: a capital in the middle of a sentence.
 */
const COMMON = new Set(
  // The app's own words, and the languages.
  (
    'home news events event library community messages message profile settings feed post posts ' +
    'group groups page pages chat photo photos comment comments notifications directory people ' +
    'member members admin moderator team app nouzot nouzòt android iphone ios apple google phone ' +
    'button screen test tester user beta creole kreyol kouri vini kouri-vini french francais ' +
    'français spanish espanol english louisiana louisiane cajun lafayette orleans new ' +
    // Names that are ordinary words.
    'will may mark rose grace hope art bill grant drew chase rich jack pat bob sue frank ' +
    'faith joy dawn june april august summer autumn sky star page lane dean ray gene guy josh ' +
    'an ann in on la le les de des du van von the and et da di el al ben don can cat max ' +
    'pierre marie noel noël blanche claire clair rené ange'
  )
    .split(' ')
    .map(fold),
);

/** Lower case, without accents or invisible characters. */
function fold(s: string): string {
  return s
    .normalize('NFKD')
    .replace(/[\p{M}\p{Cf}]/gu, '')
    .toLowerCase();
}

interface Word {
  /** Folded. */
  w: string;
  capital: boolean;
  /** First in its sentence or line, where a capital says nothing. */
  starts: boolean;
}

function wordsOf(text: string): Word[] {
  const clean = text.normalize('NFC').replace(/\p{Cf}/gu, '');
  const found: Word[] = [];
  let end = 0;
  for (const m of clean.matchAll(/[\p{L}\p{M}\p{N}_]+/gu)) {
    const between = clean.slice(end, m.index);
    found.push({
      w: fold(m[0]),
      capital: /^\p{Lu}/u.test(m[0]),
      starts: found.length === 0 || /[.!?:;\n"“«(*•]/u.test(between),
    });
    end = m.index + m[0].length;
  }
  return found;
}

const asName = (x: Word) => x.capital && !x.starts;

/** The name in full, its words in a row. */
function inFull(text: readonly Word[], name: readonly Word[]): Word[][] {
  const [first] = name;
  if (!first) return [];
  return text.flatMap((x, i) => {
    if (x.w !== first.w || i + name.length > text.length) return [];
    const run = text.slice(i, i + name.length);
    return run.every((r, j) => r.w === name[j]?.w) ? [run] : [];
  });
}

function saysOwn(text: readonly Word[], own: string): boolean {
  const name = wordsOf(own);
  if (name.length > 1 && inFull(text, name).length > 0) return true;
  // One part is enough to know the writer: "It's Marguerite, I can't post."
  const parts = new Set(name.map((n) => n.w).filter((w) => w.length >= 3 || name.length === 1));
  return text.some((x) => parts.has(x.w) && (!COMMON.has(x.w) || asName(x)));
}

function saysOther(text: readonly Word[], other: string): boolean {
  const name = wordsOf(other);
  if (name.every((n) => COMMON.has(n.w) || n.w.length < 2)) return false;
  const runs = inFull(text, name);
  // One word counts when it is written like a name, so that a member called
  // "Sunshine" stops nobody from writing about sunshine.
  return name.length > 1
    ? runs.length > 0
    : runs.some(([x]) => x?.capital || /\d|_/.test(x?.w ?? ''));
}

/** True when the words hold something that identifies a person who uses the app. */
export function identifies(text: string, names: Names): boolean {
  const seen = text.normalize('NFKC').replace(/\p{Cf}/gu, '');
  if (reaches(seen)) return true;
  const words = wordsOf(text);
  return (
    (names.own !== null && saysOwn(words, names.own)) ||
    names.others.some((n) => saysOther(words, n))
  );
}
