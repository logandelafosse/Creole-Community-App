// Which pull requests wait for the owner's press of Approve on GitHub, and whether one is ready to
// be shown to him (docs/agents/owner-review.md). The owner chose the four kinds on 2026-12-28.
import { ownerReason } from './protected.mjs';

const DEFINES = String.raw`\b(create(\s+or\s+replace)?|alter|drop)\s+(function|view|procedure)(\s+if\s+exists)?\s+`;
const sql = (...sources) => sources.map((source) => new RegExp(source, 'i'));

// Functions that answer "may this person see or do this?", in any module.
const DECIDES = [
  String.raw`(can|may|require|sees|hides|is|was)_\w+|require|hides|join|block|unblock|suspend|refusal|advance|rules_accepted|any_block_between|target_open_to|set_organizer|who_can\w*`,
  String.raw`\w*(visible|hidden|blocked|admit|_role|_roles|authority|participation_problem|_join_|staff|admin)\w*`,
].join('|');

export const KINDS = {
  access: {
    label: 'who can see or do what',
    // The page written from the database (access-page.mjs) lost a check, a rule or a line.
    test: (f) => f.lost?.length > 0,
    sql: sql(
      String.raw`\b(create|alter|drop)\s+policy\b`,
      String.raw`\b(disable|no\s+force)\s+row\s+level\s+security\b`,
      // Rights: anything for visitors, and for members all but "execute on function".
      String.raw`\bgrant\b[^;]*\bto\b[^;]*\b(anon|public)\b`,
      String.raw`\bgrant\s+(?!execute\s+on\s+function\b)[^;]*\bto\b[^;]*\bauthenticated\b`,
      String.raw`\bgrant\s+(?!execute\b)(?:(?!\bon\b)[^;])*\bto\b[^;]*;`,
      String.raw`\brevoke\s+(select|insert|update|delete)\b`,
      String.raw`\b(alter|create|drop)\s+(role|user)\b|\bowner\s+to\b|\bbypassrls\b|\bset\s+role\b`,
      String.raw`\bdrop\s+schema\b`,
      // A view answers with the caller's own rights only when it says so.
      String.raw`\bcreate\s+(or\s+replace\s+)?(materialized\s+)?view\b(?![^;]{0,200}?security_invoker\s*=\s*(true|on))`,
      String.raw`\bsecurity_invoker\s*=\s*(false|off)\b|\breset\s*\(\s*security_invoker`,
      // The tables and settings that say who may do what.
      String.raw`\b(insert\s+into|update|delete\s+from)\s+(storage\.buckets|identity\.roles|kernel\.invariant_exemptions)\b`,
      String.raw`\binvariant_exemptions\b`,
      String.raw`'(identity\.signup_mode|messaging\.default_policy|groups\.create_min_active_days|feedback\.visitor_enabled)'`,
      String.raw`${DEFINES}(?!api\.)\w+\.(${DECIDES})\s*(\(|as\b|with\b|;|$)`,
    ),
  },
  signIn: {
    label: 'sign-in and erasing accounts',
    file: /^supabase\/(config\.toml$|templates\/)|^supabase\/functions\/(_shared\/(caller|cors|jwt|invoke|serve|service|apple)\.ts$|(apple-token|delete-account|feedback-erase)\/(?!.*test))/,
    // Who may call a server function.
    code: /\bcallers\b/,
    sql: sql(
      String.raw`\bon\s+(auth\.\w+|identity\.accounts)\b[^;]*\bexecute\b|\bdrop\s+trigger\b[^;]*\bon\s+(auth|identity)\.|\balter\s+table\s+(if\s+exists\s+|only\s+)*(auth\.|(identity\.(accounts|roles)|storage\.objects)\b[^;]*\b(disable\s+trigger|drop\s+constraint))`,
      String.raw`'identity\.deletion_grace_days'|\bkernel\.purge_steps\b`,
      // The ways in that the sign-in screen offers.
      String.raw`\bsign_in_methods\b`,
      String.raw`${DEFINES}identity\.(on_auth|guard_access|keep_password|end_sessions|apple|store_apple|admit_apple|bootstrap|cleanup_pending)\w*`,
      String.raw`${DEFINES}\w+\.\w*(purge_(account|apple|tick|due)|deletion)\w*`,
    ),
  },
  mergeRules: { label: 'the merge rules', test: ownerReason },
  liveTools: {
    label: 'tools that touch live',
    // Everything a hosted job runs (a test follows its imports), what picks a build's database, and
    // what decides which package such a script gets under a name.
    file: new RegExp(
      [
        String.raw`^tools\/(hosted|sentry|app)\/`,
        String.raw`^scripts\/db\/((migrate|bootstrap|import-library)\.mjs|verify\.sql)$`,
        String.raw`^tools\/db\/(migrate|bootstrap|library|pg)-lib\.mjs$`,
        String.raw`^apps\/mobile\/((eas|backends)\.json|app\.config\.\w+)$|(^|\/)\.eas\/|^\.github\/workflows\/hosted\.yml$`,
        String.raw`^(scripts|tools)\/(.*\/)?package\.json$|(^|\/)(npm-shrinkwrap\.json$|node_modules\/)`,
        String.raw`^supabase\/functions\/(.*\/)?(deno\.jsonc?|deno\.lock|import_map\.json)$`,
        String.raw`(^|\/)\.env(?!\.example$)`,
      ].join('|'),
    ),
    // The package that talks to the database, and a file that is only a link to another.
    test: (f) => f.driver === true || f.link === true,
  },
};

/**
 * SQL without its comments and without the quotes around names. Text in quotes stays, since a
 * function may run it, and `--` or a slash and star in it start no comment.
 */
export function plainSql(text) {
  let out = '';
  for (let i = 0; i < text.length;) {
    const rest = text.slice(i, i + 2);
    if (rest === '--') {
      const end = text.indexOf('\n', i);
      i = end === -1 ? text.length : end;
    } else if (rest === '/*') {
      // Postgres nests these.
      let depth = 1;
      for (i += 2; i < text.length && depth;) {
        const pair = text.slice(i, i + 2);
        depth += pair === '/*' ? 1 : pair === '*/' ? -1 : 0;
        i += pair === '/*' || pair === '*/' ? 2 : 1;
      }
      out += ' ';
    } else if (text[i] === '$' && /^\$(\w*)\$/.test(text.slice(i, i + 80))) {
      // A function's body: read by itself, so an odd quote in it changes nothing after it.
      const [tag] = /^\$(\w*)\$/.exec(text.slice(i, i + 80));
      const end = text.indexOf(tag, i + tag.length);
      const body = text.slice(i + tag.length, end === -1 ? text.length : end);
      out += ` ${plainSql(body)} `;
      i = end === -1 ? text.length : end + tag.length;
    } else if (text[i] === "'") {
      const escapes = /(^|[^\w$])e$/i.test(text.slice(Math.max(0, i - 2), i));
      const string = escapes ? /'(?:[^'\\]|\\[^]|'')*'?/y : /'(?:[^']|'')*'?/y;
      string.lastIndex = i;
      const [quoted] = string.exec(text);
      out += quoted;
      i += quoted.length;
    } else {
      if (text[i] !== '"') out += text[i];
      i += 1;
    }
  }
  return out;
}

const stripComments = (text) => (text ?? '').replace(/<!--[^]*?-->/g, '');

const NOT_AN_ANSWER = /^(tbd|todo|to do|pending|later|unknown|wip|n\/?a|\?+)\W*$/i;

/** Whether somebody wrote something here: a word or a number, and not a stand-in for one. */
export function says(text) {
  const plain = (text ?? '')
    .replace(/&#?\w+;/g, ' ')
    .replace(/[*_`#>|~-]/g, ' ')
    .trim();
  return /[\p{L}\p{N}]/u.test(plain) && !NOT_AN_ANSWER.test(plain);
}

/** The text after a `Label:` that starts a line, whatever marks stand around it. */
function lineAfter(body, label) {
  const line = new RegExp(`^[\\s>*_-]*${label}[*_]*:[*_]*[^\\S\\r\\n]*(.*)$`, 'im');
  const text = line
    .exec(stripComments(body))?.[1]
    .replace(/[*_]+$/, '')
    .trim();
  return says(text) ? text : undefined;
}

/**
 * What a line that starts with this label says, however it is marked up; undefined without one, or
 * when it says no. An empty one still asks: the owner is asked once too often rather than never.
 */
function asksFor(body, label) {
  const line = new RegExp(`^[^\\p{L}\\n]*(?:x\\]\\s*)?${label}\\b[^\\p{L}\\p{N}\\n]*(.*)$`, 'gimu');
  return [...stripComments(body).matchAll(line)]
    .map(([, reason]) => reason.replace(/[*_`\s]+$/, ''))
    .find((reason) => !/^(no|none|not needed|n\/a)\W*$/i.test(reason));
}

/**
 * Why a pull request waits for the owner: [{ kind, because }], empty when it doesn't.
 * `files` is what changedLines (stack.mjs) returns.
 */
export function ownerKinds({ files, body = '', branch = '' }) {
  const found = [];
  for (const { label, file, code, sql: statements = [], test } of Object.values(KINDS)) {
    const because = files
      .filter(
        (f) =>
          [f.from, f.path].some((name) => name && file?.test(name)) ||
          (f.text &&
            f.path.endsWith('.sql') &&
            statements.some((re) => re.test(plainSql(f.text)))) ||
          (f.text && f.path.endsWith('.ts') && !/_?test\.ts$/.test(f.path) && code?.test(f.text)) ||
          test?.(f),
      )
      // What a page lost says more than its name.
      .map((f) =>
        f.lost?.length
          ? `${f.path}: ${f.lost.slice(0, 5).join('; ')}${f.lost.length > 5 ? `; and ${f.lost.length - 5} more` : ''}`
          : f.path,
      );
    if (because.length) found.push({ kind: label, because });
  }
  // Every fix from the daily audit, whatever it touches.
  if (/^(claude|agent)\/audit-/.test(branch) || asksFor(body, 'Audit finding') !== undefined) {
    found.push({ kind: 'a fix from the daily audit', because: [] });
  }
  // What no rule above can see: the author or the reviewer asks.
  const asked = asksFor(body, 'Owner review');
  if (asked !== undefined) {
    found.push({ kind: `asked for: ${asked || 'no reason given'}`, because: [] });
  }
  return found;
}

/** The kinds in one line. A file's name can hold a line break, which GitHub's log would obey. */
export const describeKinds = (kinds) =>
  kinds
    .map(({ kind, because }) => (because.length ? `${kind} (${because.join(', ')})` : kind))
    .join('; ')
    .replace(/\s+/g, ' ');

const OVERVIEW_LINES = [
  'Who can see or do something new',
  'Who loses something',
  'Left out',
  'Turned down, and why',
];
export const VERDICT = "Reviewer's verdict";
export const REVIEWED = 'Reviewed change';

function sections(body) {
  const found = new Map();
  let current;
  for (const line of stripComments(body).replaceAll('’', "'").split(/\r?\n/)) {
    const heading = /^##\s+(.+?)\s*$/.exec(line)?.[1].toLowerCase();
    if (heading) {
      current = [];
      found.set(heading, current);
    } else current?.push(line);
  }
  return new Map([...found].map(([name, lines]) => [name, lines.join('\n').trim()]));
}

/** The rows of the first table in a section, without its header, as lists of cells. */
function rows(section) {
  const lines = section.split('\n').filter((line) => line.trim().startsWith('|'));
  return lines.slice(2).map((line) =>
    line
      .trim()
      .replace(/^\||\|$/g, '')
      .split(/(?<!\\)\|/)
      .map((cell) => cell.trim()),
  );
}

/** What a section says besides its labelled lines. */
export const besidesLabels = (section, labels) =>
  labels.reduce(
    (text, label) => text.replace(new RegExp(`^[^\\n]*${label}[*_]*:.*$`, 'im'), ''),
    section,
  );

const linesFor = (section, label) =>
  section.match(new RegExp(`^[\\s>*_#\\d.)-]*${label}[*_]*\\s*:.*$`, 'gim')) ?? [];

/** Words that turn a pass into a condition, or into its opposite. */
const NOT_YET =
  /\b(once|until|unless|if|when|but|except|pending|not|fix[\s-]+first)\b|n['’]t\b|\W+no\W*$/i;

/** Why a section gives no clear pass, or ''. "pass once this is fixed" is none. */
function verdictProblem(section) {
  if (linesFor(section, VERDICT).length > 1) {
    return `"${VERDICT}:" stands there more than once. Keep the newest.`;
  }
  const [first] = (lineAfter(section, VERDICT) ?? '').split(/\.\s/);
  if (!/^[*_`]*pass(ed)?\b/i.test(first)) {
    return `"${VERDICT}:" under "## Verification" must start with "pass".`;
  }
  const condition = NOT_YET.exec(first)?.[0].trim();
  return condition
    ? `The first sentence after "${VERDICT}:" says "${condition}", which reads like a condition. Say "pass." and put the rest in sentences after it.`
    : '';
}

/** What is missing from a description the owner would read. Empty when it is ready for him. */
export function ownerTemplateProblems(body) {
  const found = sections(body);
  const section = (heading) => found.get(heading.toLowerCase()) ?? '';
  const problems = [];
  const text = (heading, labels = []) => {
    if (!says(besidesLabels(section(heading), labels))) {
      problems.push(`"## ${heading}" is missing or empty.`);
    }
  };
  const table = (heading, columns) => {
    const filled = rows(section(heading)).filter((cells) => cells.some(says));
    if (!filled.length) problems.push(`"## ${heading}" needs a row in its table.`);
    else if (filled.some((cells) => cells.length < columns || !cells.every(says))) {
      problems.push(`A row under "## ${heading}" has an empty cell.`);
    }
  };
  const lines = (heading, labels) => {
    for (const label of labels) {
      if (!lineAfter(section(heading), label)) {
        problems.push(`"${label}:" is missing or empty under "## ${heading}".`);
      }
    }
  };
  text('Problem statement');
  table('End goal', 2);
  text('Overview of the solution', OVERVIEW_LINES);
  lines('Overview of the solution', OVERVIEW_LINES);
  table('Sharp edges', 3);
  lines('Sharp edges', ['To undo it']);
  text('Verification', [VERDICT, REVIEWED]);
  const verdict = verdictProblem(section('Verification'));
  if (verdict) problems.push(verdict);
  return problems;
}

/** The short name of a change (changeHash in stack.mjs), as a reviewer's pass gives it. */
export const changeId = (hash) => hash.slice(0, 12);

/**
 * Why no reviewer's pass covers this change, or ''. The pass and the change it is for stand in the
 * description. The answer never says which name would do: only the reviewer looks that up.
 */
export function reviewProblem(body, hash) {
  // What GitHub shows as code, or hides after an open comment, is no pass.
  const shown = (body ?? '').replace(
    /^[ \t>]*(?:(?:[-*+]|\d+[.)])[ \t]+)?(```|~~~)[^`\n]*$[^]*?(^[ \t>]*\1.*$|$(?![^]))/gm,
    '',
  );
  const section = sections(shown.replace(/<!--(?![^]*?-->)[^]*$/, '')).get('verification') ?? '';
  const verdict = verdictProblem(section);
  if (verdict) return `No reviewer has passed this yet. ${verdict}`;
  if (linesFor(section, REVIEWED).length > 1) {
    return `"${REVIEWED}:" stands there more than once. Keep the newest.`;
  }
  const id = /^[`*_\s]*([0-9a-f]{12})[`*_.\s]*$/i.exec(lineAfter(section, REVIEWED) ?? '')?.[1];
  if (!id) {
    return `The pass doesn't say for which change: add the line "${REVIEWED}:" that the reviewer reported.`;
  }
  return id.toLowerCase() === changeId(hash)
    ? ''
    : "The reviewer's pass is for other code than this. Have the change since then reviewed, and put in the line from that review.";
}

/**
 * The change the owner approved before, if an earlier run of this workflow shows it. `runs` is
 * [{ title, approvals, jobs }] from GitHub's API; a run's title and job names come from main's copy
 * of the workflow, and only GitHub writes an approval.
 */
export function approvedBefore({ runs, number, change, owner }) {
  return runs.some(({ title, approvals, jobs }) => {
    if (!title?.startsWith(`#${number} `)) return false;
    const answers = approvals.filter((a) => a.environments?.some((e) => e.name === 'owner-review'));
    return (
      answers.length > 0 &&
      answers.every((a) => a.state === 'approved' && a.user?.login === owner) &&
      jobs.some((job) => job.name === approvalJob(change) && job.conclusion === 'success')
    );
  });
}

export const approvalJob = (change) => `Approved change ${change}`;

/** A line that holds one whole quoted value, or a plain one with a quote somewhere in it. */
const QUOTED = /^ *(- )?([\w-]+: )?('[^']*'|"[^"\\]*"|[\w$](?!.*: ).*)$/;

/**
 * Whether a workflow in the pull request could report under a gate's name, beside the real one:
 * '' when it can't, or what to change. GitHub can't tell two checks with one name apart. `file` is
 * its path and `text` its content.
 *
 * YAML has many ways to write a name, and nothing here reads YAML. So the parts that decide one
 * have to be written the plain way, as every workflow here is, and anything else is a problem.
 */
export function workflowProblem(file, text) {
  if (/[^\S \r\n]|\u0085|\r(?!\n)/.test(text)) return 'has a tab or an odd space or line break';
  const lines = text
    .split(/\r?\n/)
    .map((line) => line.replace(/(^|\s)#.*$/, '').trimEnd())
    .filter(Boolean);
  if (!lines.length) return '';

  // Quotes and brackets can run over several lines and hold text that looks like a part of its
  // own. So nothing may stand before the first part or after `jobs:`, and each part has one place.
  const top = lines
    .filter((line) => /^\S/.test(line))
    .map((line) => ({ line, key: /^([\w-]+):( |$)/.exec(line)?.[1] }));
  if (/^\s/.test(lines[0])) return 'has to start at the left edge';
  const odd = top.find(({ key }) => !key);
  if (odd) return `needs a plain \`key:\` where it has \`${odd.line.slice(0, 40)}\``;
  const keys = top.map(({ key }) => key);
  if (new Set(keys).size !== keys.length) return 'has a part that stands there twice';
  if (!keys.includes('on')) return 'needs `on:`';
  if (top.at(-1).line !== 'jobs:') return 'needs a plain `jobs:` as its last part';
  for (const line of lines.slice(0, lines.lastIndexOf('jobs:'))) {
    const rest = line.replace(/'[^']*'|"[^"\\]*"/g, '');
    const count = (signs) => [...rest].filter((sign) => signs.includes(sign)).length;
    if ((/['"]/.test(line) && !QUOTED.test(line)) || count('[{') !== count(']}')) {
      return `needs its quotes and brackets around one whole value, on one line: \`${line.trim().slice(0, 40)}\``;
    }
  }

  if (/^\.github\/workflows\/(owner-review|pr-gates)\.ya?ml$/.test(file)) {
    const on = lines.slice(lines.indexOf('on:') + 1);
    const event = on.slice(
      0,
      on.findIndex((line) => /^\S/.test(line)),
    );
    return lines.includes('on:') &&
      event[0] === '  pull_request_target:' &&
      event.length === 2 &&
      /^ {4}types: \[[\w, ]+\]$/.test(event[1])
      ? ''
      : 'has to start on `pull_request_target` alone, as the gate that it is';
  }
  if (!keys.includes('permissions')) return 'needs `permissions:`';

  // Someone who may write checks can give one any name.
  for (const [i, line] of lines.entries()) {
    const at = /^( *)permissions:(.*)$/.exec(line);
    if (!at || at[1].length > 4) continue;
    if (!['', ' {}', ' read-all'].includes(at[2])) return 'needs its `permissions:` as a list';
    if (at[2] === '' && (lines[i + 1]?.search(/\S/) ?? 0) <= at[1].length) {
      return 'has nothing under `permissions:`';
    }
    for (const right of lines.slice(i + 1)) {
      if (right.search(/\S/) <= at[1].length) break;
      const [, name, level] = /^ +([a-z-]+): (read|write|none)$/.exec(right) ?? [];
      if (!name) return 'has a line under `permissions:` that is no plain `name: read`';
      if (level === 'write' && ['checks', 'statuses'].includes(name)) {
        return `may not have \`${name}: write\`, since it could then report any check`;
      }
    }
  }

  const jobs = lines.slice(lines.lastIndexOf('jobs:') + 1);
  const gate = (name) => /^(owner-review|pr-gates|reviewed)$/i.test(name.trim());
  if (jobs[0]?.search(/\S/) !== 2) return 'has jobs that are not two spaces in';
  let before = '';
  for (const line of jobs) {
    const indent = line.search(/\S/);
    if (indent === 2) {
      const name = /^ {2}([\w-]+):$/.exec(line)?.[1];
      if (!name) return 'has a job that is no plain `name:`, two spaces in';
      if (gate(name)) return `has a job called \`${name}\``;
    } else if (indent === 4) {
      const [, key, value] = /^ {4}([\w-]+):(?: (.*))?$/.exec(line) ?? [];
      if (!key) return 'has a line in a job that is no plain `key:`, four spaces in';
      if (key === 'name' && (!/^\w[\w .,&+()/-]*$/.test(value ?? '') || gate(value))) {
        return 'has a job whose `name:` is a gate, or not plain words';
      }
    } else if (indent < 4 || /^ {2}\S/.test(before)) {
      return 'has a job whose lines are not two and four spaces in';
    }
    before = line;
  }
  return '';
}
