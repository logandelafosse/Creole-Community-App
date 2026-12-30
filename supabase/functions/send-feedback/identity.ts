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
  // The same, spaced out.
  /[^\s@] ?@ ?(?:gmail|yahoo|outlook|hotmail|icloud|aol|proton(?:mail)?)\.\w/iu,
  // A profile, or a chat with someone. The first part of the path is the person, except for
  // the sites' own pages: an event, a group, a search.
  /\b(?:facebook|fb|instagram|tiktok|twitter|x|threads|linkedin|snapchat|bsky|venmo)\.(?:com|net|app|me)\/(?!(?:watch|events|groups|pages|news|hashtag|explore|search|home|login|settings|help|policies|privacy|legal)(?![\w.-]))[@\w.-]+/iu,
  /\bfacebook\.com\/groups\/[^\s/]+\/user\//iu,
  /\byoutube\.com\/(?:@|c\/|channel\/|user\/)\S+/iu,
  /\b(?:wa|t|m|fb|discord|signal)\.(?:me|gg)\/\S+/iu,
  /\b(?:linktr\.ee|cash\.app)\/\S+/iu,
  // An id of the app, as in a link to a member's profile.
  /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/iu,
  // A member code (0080), and a join code (0007), which would let anybody in.
  /(?<![\p{L}\p{N}]|\p{L}['’])M-[2-9A-HJKMNP-Z]{5}(?![\p{L}\p{N}])/iu,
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
  // Its seven digits alone, with their dash: "error 500 2026 times" and "312.4587 ms" have none.
  /(?<![\p{L}\p{N}])(?<!\d[-.])[2-9]\d{2} ?- ?\d{4}(?![\d-])(?! ?(?:posts|photos|comments|messages|members|people|times|likes|words|characters|items|events|ms|px|kb|mb)\b)/iu,
  // France, and any number written with its country's code.
  /(?<![\p{L}\p{N}])(?<!\d\.)0\d(?: ?[-./]? ?\d{2}){4}(?!\d)/u,
  /\+\d(?:[ ./()-]{0,3}\d){7,14}(?!\d)/u,
];

/** Dates, times and builds look like phone numbers to the patterns above. */
const NOT_PHONES: readonly RegExp[] = [
  /(?<!\d)\d{4}([-./])\d{1,2}\1\d{1,2}(?!\d)/g,
  /(?<!\d|\d[-./])\d{1,2}([-./])\d{1,2}\1\d{4}(?![-./]?\d)/g,
  /(?<!\d)\d{1,2}:\d{2}(?::\d{2})?(?!\d)/g,
  /\b(?:build|version) ?[#:]? ?\d+(?![-./ ]*\d)/gi,
  // The largest whole number of many systems, which errors like to show.
  /(?<!\d)214748364[78](?!\d)/g,
];

function reaches(written: string): boolean {
  // Every dash is one dash, and every space one space.
  const text = written.replace(/[\p{Pd}\u2212]/gu, '-').replace(/[^\S\n]+/gu, ' ');
  if (PATTERNS.some((p) => p.test(text))) return true;
  for (const [, name = ''] of text.matchAll(HANDLE)) {
    const w = fold(name).replace(/[.-]+$/, '');
    if (!NOT_A_HANDLE.test(w) && !APP.has(w)) return true;
  }
  let numbers = text;
  for (const n of NOT_PHONES) numbers = numbers.replace(n, ' number ');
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
  isn aren wasn weren doesn didn hasn haven hadn won wouldn can couldn shouldn ain
  s t m re ve ll d nothing something anything everything someone anyone everyone nobody
  happen happens happened keep keeps get gets got getting go goes going went gone come comes
  make makes made try tries tried use used using add added delete deleted edit edited change
  changed find found click clicked turn turned start started stop stopped want need needs like likes
  calendar date time times day days week month year hour minute minutes number top bottom left right
  side middle size small big large long short first last next previous old same different other
  another many few lot less full half good bad nice great better best slowly fast please thanks
  sorry hello hi hey help question answer account server internet wifi network battery sound voice
  map book books article articles story stories letter letters font color colors colour icon logo
  search result results filter refresh reload restart keyboard camera file files folder
  la le les de des du von da di el et
  un une ce ca c est sont pas ne n je j tu il on nous vous ils mon ma mes son sa ses
  dans pour par sur avec sans mais ou qui que qu quoi quand si plus tres tout tous rien ici
`);

/** Names that are also ordinary words: they count when they are written like a name. */
const WORDS = set(`
  will may mark rose grace hope art bill grant drew chase rich pat sue frank faith joy dawn june
  april august summer autumn sky star lane ray gene guy don cat max jack clay cliff dale dean glen
  heath ivy lily daisy olive pearl ruby amber ginger iris violet hazel holly robin wade skip buck
  chip dash hunter mason miles ty peg gay earl duke king prince noel blanche clair claire ange elle al van
`);

/** Those that open a sentence as an ordinary word: "Will it load?", "Mark all as read". */
const OPENERS = set('will may mark don hope grant max skip star rich chase dash art bill elle van');

const MONTHS = set('may june april august');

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
  /** All in capitals. */
  loud: boolean;
  /** Which line it is on. */
  line: number;
  /** What follows it, up to the next word. */
  after: string;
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
      loud: m[0] !== m[0].toLowerCase() && m[0] === m[0].toUpperCase(),
      starts: found.length === 0 || /[.!?:;\n\r"“«(*•]/u.test(between),
      line,
      after: '',
    });
    const last = found.at(-2);
    if (last) last.after = between;
    end = m.index + m[0].length;
  }
  const last = found.at(-1);
  if (last) last.after = clean.slice(end);
  // In a line all in capitals, a capital says nothing.
  const rows = new Map<number, Word[]>();
  for (const x of found) {
    const row = rows.get(x.line);
    if (row) row.push(x);
    else rows.set(x.line, [x]);
  }
  for (const row of rows.values()) {
    if (row.length > 2 && row.every((x) => x.loud)) for (const x of row) x.capital = false;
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
  /(?:^| )(?:i m|im|i am|this is|it s|thanks|thank you|cheers|regards|love)$/.test(
    before(text, at, 2),
  );

/** A capital that no start of a sentence explains. */
const asName = (run: readonly Word[]) => run.some((x) => x.capital && !x.starts);

/** One of WORDS, or two letters, written like a name and not like the word. */
function named(text: readonly Word[], at: number): boolean {
  const x = text[at];
  if (!x?.capital) return false;
  const next = text[at + 1];
  const date = /\d$|^(?:in|since|until|till|by|on|of|last|early|late|mid|before|after)$/;
  if (MONTHS.has(x.w) && (date.test(text[at - 1]?.w ?? '') || /^\d/.test(next?.w ?? ''))) {
    return false;
  }
  if (!x.starts || !OPENERS.has(x.w)) return true;
  // "It crashed. Mark", "Mark, Lafayette", "Mark can't post", "Mark's photo".
  return (
    next?.line !== x.line ||
    /^\s*[,(]|^\s+\p{Pd}\s/u.test(x.after) ||
    (/^['’]$/.test(x.after) && next.w === 's') ||
    /^(?:can|cannot|is|isn|was|wasn|has|hasn|had|got|could|couldn|from|sent|posted|wrote|said)$/.test(
      next.w,
    )
  );
}

function saysInFull(text: readonly Word[], name: readonly Word[]): boolean {
  const found = places(text, name);
  const [only] = name;
  if (name.length === 1 && only && WORDS.has(only.w)) return found.some((i) => named(text, i));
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
  const parts = new Set(name.map((n) => n.w).filter((w) => w.length >= 2 || name.length === 1));
  return text.some((x, i) => {
    if (!parts.has(x.w)) return false;
    const little = x.w.length < 3 && !APP.has(x.w);
    if ((!ordinary(x.w) && !little) || introduced(text, i, 1)) return true;
    return (WORDS.has(x.w) || little) && (named(text, i) || maybeIntroduced(text, i));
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
