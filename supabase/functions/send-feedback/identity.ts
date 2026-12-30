// Whether what a person wrote holds something that identifies someone who uses
// the app. Feedback becomes a public issue with the words as written, never
// rewritten, so a text that names somebody is refused and goes back to its
// writer, who takes the name out.
//
// It looks for ways to reach a person (an email address, a phone number, an @name, a
// profile on a social network), codes and ids of the app, the writer's own name, and
// the names other members go by. It can miss: another member's first name alone, a
// name spelled another way, "the woman who runs the Friday table". So the app also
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
  // A profile, or a chat with someone. The first part of the path is the person, except for
  // the sites' own pages: an event, a group, a search.
  /\b(?:facebook|fb|instagram|tiktok|twitter|x|threads|linkedin|snapchat|bsky|venmo)\.(?:com|net|app|me)\/(?!(?:watch|events|groups|pages|news|hashtag|explore|search|home|login|settings|help|policies|privacy|legal)(?![\w.-]))[@\w.-]+/iu,
  /\byoutube\.com\/(?:@|c\/|channel\/|user\/)\S+/iu,
  /\b(?:wa|t|m|fb|discord|signal)\.(?:me|gg)\/\S+/iu,
  /\b(?:linktr\.ee|cash\.app)\/\S+/iu,
  // An id of the app, as in a link to a member's profile.
  /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/iu,
  // A member code (0080), and a join code (0007), which would let anybody in.
  /(?<![\p{L}\p{N}])M-[2-9A-HJKMNP-Z]{5}(?![\p{L}\p{N}])/iu,
  /(?<![\p{L}\p{N}])[2-9A-HJ-NP-Z]{5}-[2-9A-HJ-NP-Z]{5}(?![\p{L}\p{N}])/u,
  /(?<![\p{L}\p{N}])(?=[a-z-]*[2-9])(?=[2-9-]*[a-z])[2-9a-hj-np-z]{5}-?[2-9a-hj-np-z]{5}(?![\p{L}\p{N}])/iu,
];

/** An @name: letters, or digits and letters. */
const HANDLE = /(?<![\p{L}\p{N}_])@(?=[\p{N}_.]*\p{L})([\p{L}\p{N}_][\p{L}\p{N}_.-]+)/gu;
/** What follows an @ without being a name: "@5pm", "@15h30", "@2x". */
const NOT_A_HANDLE = /^\d{1,2}(?:[ap]m|h(?:\d{2})?|x)$/u;

const PHONES: readonly RegExp[] = [
  // North America, with or without the 1; no area or exchange starts with 0 or 1.
  /(?<![\p{L}\p{N}])(?<!\d\.)(?:\+?1 ?[-./]? ?)?\(?[2-9]\d{2}\)? ?[-./]? ?[2-9]\d{2} ?[-./]? ?\d{4}(?!\d)/u,
  // Its seven digits alone, which need the dash or the dot: "error 500 2026 times" has neither.
  /(?<![\p{L}\p{N}])(?<!\d[-.])[2-9]\d{2} ?[-.] ?\d{4}(?![\d-])/u,
  // France, and any number written with its country's code.
  /(?<![\p{L}\p{N}])(?<!\d\.)0\d(?: ?[-./]? ?\d{2}){4}(?!\d)/u,
  /\+\d(?:[ ./()-]{0,3}\d){7,14}(?!\d)/u,
];

/** Dates and times look like phone numbers to the patterns above. */
const DATES: readonly RegExp[] = [
  /(?<!\d)\d{4}([-./])\d{1,2}\1\d{1,2}(?!\d)/g,
  /(?<!\d|\d[-./])\d{1,2}([-./])\d{1,2}\1\d{4}(?![-./]?\d)/g,
  /(?<!\d)\d{1,2}:\d{2}(?::\d{2})?(?!\d)/g,
];

function reaches(text: string): boolean {
  if (PATTERNS.some((p) => p.test(text))) return true;
  for (const [, name = ''] of text.matchAll(HANDLE)) {
    const w = fold(name).replace(/[.-]+$/, '');
    if (!NOT_A_HANDLE.test(w) && !APP.has(w)) return true;
  }
  // Every dash is one dash, and every space one space.
  let numbers = text.replace(/[\p{Pd}\u2212]/gu, '-').replace(/[^\S\n]+/gu, ' ');
  for (const d of DATES) numbers = numbers.replace(d, ' date ');
  return PHONES.some((p) => p.test(numbers));
}

// Names -------------------------------------------------------------------------------------

const set = (words: string) => new Set(words.split(/\s+/).filter(Boolean).map(fold));

/**
 * Words no report can do without: the app's own, and the small words of a sentence. A
 * member who goes by one of them, or only by several, stops nobody's report.
 */
const APP = set(`
  home news events event library community messages message profile profiles settings setting
  feed post posts comment comments group groups page pages chat chats photo photos picture video
  link links notification notifications directory people person member members user users guest
  admin moderator team app apps web site nouzot android iphone ipad ios apple google samsung pixel
  phone tablet button screen tab menu list language dark light mode test tester testers testing beta
  feedback report reports problem idea issue bug bugs crash crashes crashed crashing error errors
  blank white black grey gray slow frozen freeze freezes stuck broken wrong missing empty
  open opens opened close closed closes load loads loading loaded send sends sent sending save saved
  tap tapped press pressed scroll type typed write read see shows show showed look works work working
  update version build install sign login code email number name text word words
  creole kreyol kouri vini kv french francais spanish espanol english louisiana louisiane cajun
  lafayette orleans baton rouge new
  a an the and or but not no yes ok if when then than so as at by for from in into of off on out
  over to up with after before again back down here there where what which who why how all any some
  each every only just also even more most very too now today yesterday still never always
  i me my it its is am are was were be been do does did has have had can could should would
  you your we our they them their this that these those one two
  la le les de des du van von da di el al et
`);

/** Names that are also ordinary words: they count when they are written like a name. */
const WORDS = set(`
  will may mark rose grace hope art bill grant drew chase rich pat sue frank faith joy dawn june
  april august summer autumn sky star lane ray gene guy don cat max jack clay cliff dale dean glen
  heath ivy lily daisy olive pearl ruby amber ginger iris violet hazel holly robin wade skip buck
  chip dash hunter mason miles ty peg gay earl duke king prince noel blanche clair ange
`);

const ordinary = (w: string) => w.length < 2 || APP.has(w) || WORDS.has(w);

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
  /** Which line it is on. */
  line: number;
}

function wordsOf(text: string): Word[] {
  const clean = text.normalize('NFKC').replace(/\p{Cf}/gu, '');
  const found: Word[] = [];
  let end = 0;
  let line = 0;
  for (const m of clean.matchAll(/[\p{L}\p{M}\p{N}_]+/gu)) {
    const between = clean.slice(end, m.index);
    if (/[\n\r]/.test(between)) line += 1;
    found.push({
      w: fold(m[0]),
      capital: /^\p{Lu}/u.test(m[0]),
      starts: found.length === 0 || /[.!?:;\n\r"“«(*•]/u.test(between),
      line,
    });
    end = m.index + m[0].length;
  }
  return found;
}

/** Where the name stands in the text, its words in a row: the index of each first word. */
function places(text: readonly Word[], name: readonly Word[]): number[] {
  return text.flatMap((_, i) => (name.every((n, j) => text[i + j]?.w === n.w) ? [i] : []));
}

const before = (text: readonly Word[], at: number, count: number) =>
  text
    .slice(Math.max(0, at - count), at)
    .map((x) => x.w)
    .join(' ');

/** Said to be a name: alone on its line as a signature is, "Rose here", "my name is rose". */
function introduced(text: readonly Word[], at: number, length: number): boolean {
  const line = text[at]?.line;
  const next = text[at + length];
  const alone = at > 0 && text[at - 1]?.line !== line && next?.line !== line;
  return (
    alone ||
    (next?.w === 'here' && next.line === line && text[at]?.starts === true) ||
    /(?:^| )(?:name is|name s|call me|named|called)$/.test(before(text, at, 2))
  );
}

/** As above, in words that can also come before something else: "I'm rich". */
const maybeIntroduced = (text: readonly Word[], at: number) =>
  /(?:^| )(?:i m|im|i am|this is|it s|thanks|thank you|cheers|regards|love|from)$/.test(
    before(text, at, 2),
  );

/** A capital that no start of a sentence explains. */
const asName = (run: readonly Word[]) => run.some((x) => x.capital && !x.starts);

function saysInFull(text: readonly Word[], name: readonly Word[]): boolean {
  const found = places(text, name);
  // "Rose Page" and "Will Post" are names and also plain words.
  return name.every((n) => ordinary(n.w))
    ? found.some((i) => asName(text.slice(i, i + name.length)))
    : found.length > 0;
}

function saysOwn(text: readonly Word[], own: string): boolean {
  const name = wordsOf(own);
  if (name.length === 0) return false;
  if (name.length > 1) {
    if (saysInFull(text, name)) return true;
    if (places(text, name).some((i) => introduced(text, i, name.length))) return true;
  }
  // One part is enough to know the writer: "It's Marguerite, I can't post."
  const parts = new Set(name.map((n) => n.w).filter((w) => w.length >= 3 || name.length === 1));
  return text.some((x, i) => {
    if (!parts.has(x.w)) return false;
    if (!ordinary(x.w) || introduced(text, i, 1)) return true;
    return WORDS.has(x.w) && (asName([x]) || maybeIntroduced(text, i));
  });
}

function saysOther(text: readonly Word[], other: string): boolean {
  const name = wordsOf(other);
  if (name.every((n) => n.w.length < 2 || APP.has(n.w))) return false;
  return saysInFull(text, name);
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
