// PR shape rules. Change limits here only.
import {
  REVIEWED,
  VERDICT,
  besidesLabels,
  describeKinds,
  ownerKinds,
  ownerTemplateProblems,
  says,
} from './owner-review.mjs';
import {
  PRODUCTION_DIRS,
  isGeneratedPath,
  isProductionPath,
  isTestPath,
  isUiPath,
} from './repo.mjs';

export const PRODUCTION_LINE_LIMIT = 1000;
export const PRODUCTION_LINE_WARN = 250;
// Test lines under apps/, packages/ and supabase/ have their own limit.
export const TEST_LINE_LIMIT = 2000;

export const REQUIRED_HEADINGS = [
  'Why',
  'What changed',
  'Acceptance',
  'Scope',
  'Tradeoffs',
  'Blast Radius',
  'Verification',
];

// files: what changedLines (stack.mjs) returns.
export function countProductionLines(files) {
  return files
    .filter((f) => isProductionPath(f.path))
    .reduce((sum, f) => sum + (f.added || 0) + (f.deleted || 0), 0);
}

export function countTestLines(files) {
  return files
    .filter(
      (f) =>
        PRODUCTION_DIRS.some((dir) => f.path.startsWith(dir)) &&
        isTestPath(f.path) &&
        !isGeneratedPath(f.path),
    )
    .reduce((sum, f) => sum + (f.added || 0) + (f.deleted || 0), 0);
}

export function checkTestLimit(files) {
  const lines = countTestLines(files);
  if (lines > TEST_LINE_LIMIT) {
    return {
      level: 'error',
      message: `${lines} test lines changed; the limit is ${TEST_LINE_LIMIT}. Split the PR.`,
    };
  }
  return { level: 'ok', message: `${lines} test lines changed.` };
}

export function checkLineLimit(files) {
  const lines = countProductionLines(files);
  if (lines > PRODUCTION_LINE_LIMIT) {
    return {
      level: 'error',
      message: `${lines} production lines changed; the limit is ${PRODUCTION_LINE_LIMIT}. Split the PR.`,
    };
  }
  if (lines > PRODUCTION_LINE_WARN) {
    return {
      level: 'warn',
      message: `${lines} production lines changed (over ${PRODUCTION_LINE_WARN}). Consider splitting.`,
    };
  }
  return { level: 'ok', message: `${lines} production lines changed.` };
}

function sections(body) {
  const found = new Map();
  let current = null;
  for (const line of (body || '').split(/\r?\n/)) {
    const m = /^##\s+(.+?)\s*$/.exec(line);
    if (m) {
      current = m[1].trim().toLowerCase();
      found.set(current, []);
    } else if (current) {
      found.get(current).push(line);
    }
  }
  return found;
}

const stripComments = (text) => text.replace(/<!--[\s\S]*?-->/g, '').trim();

// A heading, a quote, a list or a folded part.
const NEW_BLOCK = /^\s*(#{1,6}\s|>|[-*+]\s|\d+[.)]\s|<\/?details|<\/?summary)/i;

const cellsOf = (line) =>
  line
    .trim()
    .replace(/^\||(?<!\\)\|$/g, '')
    .split(/(?<!\\)\|/)
    .map((cell) => cell.trim());

/**
 * The filled rows of the tables with a column "Proof", as { criterion, proof, tooMany }, and `stray`:
 * the first row that belongs to no such table, which would otherwise go unread.
 */
function provenRows(section) {
  // What stands in a code block is no table.
  const lines = section.replace(/^ *(```|~~~)[^]*?^ *\1.*$/gm, '').split(/\r?\n/);
  const isRule = (line = '') =>
    line.includes('|') && cellsOf(line).every((cell) => /^:?-+:?$/.test(cell));
  const found = [];
  let stray;
  for (let i = 0; i < lines.length; i++) {
    const header = cellsOf(lines[i]);
    const starts = isRule(lines[i + 1]) && lines[i].includes('|');
    const proof = starts ? header.findIndex((cell) => /^\W*proofs?\b/i.test(cell)) : -1;
    if (proof === -1) {
      if (starts || lines[i].trim().startsWith('|')) stray ??= lines[i].trim();
      continue;
    }
    const named = header.findIndex((cell) => /^\W*done when\b/i.test(cell));
    const criterion = named === -1 ? Math.abs(proof - 1) : named;
    // As on GitHub, a table ends at an empty line or where something else starts.
    for (i++; lines[i + 1]?.trim() && !NEW_BLOCK.test(lines[i + 1]);) {
      const row = cellsOf(lines[++i]);
      if (row.some(says)) {
        found.push({
          criterion: row[criterion] ?? '',
          proof: row[proof] ?? '',
          tooMany: row.length > header.length,
        });
      }
    }
  }
  return { found, stray };
}

const CHECKS_ANYWAY = /\bnpm run (-s |--silent )?pr-ready\b/;

/**
 * Why a proof shows nothing, or undefined. It points at something a reviewer can open or run again;
 * whether that shows the criterion is the reviewer's to say. `tree` is every file on the branch.
 */
export function proofProblem(proof, tree) {
  const quoted = [...proof.matchAll(/`([^`]+)`/g)].map(([, text]) => text.trim());
  const isThere = (text) => {
    if (text.length > 300) return false;
    // `./a.test.ts:14`, `a.test.ts#L20` and `a.test.ts › opens` all name a.test.ts.
    const file = text
      .replace(/^\.\//, '')
      .replace(/\s+[›>].*$/s, '')
      .replace(/(:\d[\d:-]*|#L\d[\dL-]*)$/, '');
    return file !== '' && tree.some((path) => path === file || path.endsWith(`/${file}`));
  };
  const paths = proof
    .split(/[\s`(),;*"'“”‘’]+/)
    .filter((word) => word.length <= 300)
    .map((word) => word.replace(/^_|[._:]+$/g, ''))
    .filter((word) => /[/.]\w/.test(word));
  if (/https:\/\/[^\s)]+/.test(proof) || [...quoted, ...paths].some(isThere)) return undefined;
  const command = quoted.find((text) => /\S\s+\S/.test(text) && !CHECKS_ANYWAY.test(text));
  if (command && says(proof.replace(command, ''))) return undefined;
  const seen = /^\W*by hand\W+(.*)$/is.exec(proof)?.[1] ?? '';
  if (seen.split(/\s+/).filter(says).length >= 4) return undefined;
  if (command) return "doesn't say what the command printed";
  if (CHECKS_ANYWAY.test(proof)) return 'is a command that every pull request runs';
  const missing = quoted.find((text) => /^\S+\.\w{1,5}([:#]\S*)?$/.test(text));
  if (missing) return `names \`${missing}\`, which isn't on this branch`;
  return 'points at nothing a reviewer can check';
}

function acceptanceProblems(section, tree) {
  const { found, stray } = provenRows(section);
  if (stray) {
    return [
      `"${stray}" under "## Acceptance" is in no table with a column "Proof". Keep the rows in one ` +
        'table: a header, a line of dashes, and no empty line between rows.',
    ];
  }
  if (!found.length) {
    return ['"## Acceptance" needs a table with the columns "Done when" and "Proof", filled in.'];
  }
  const problems = found.flatMap(({ criterion, proof, tooMany }) => {
    if (tooMany) return [`The row "${criterion}" has a cell too many. Write a | in a cell as \\|.`];
    if (!says(criterion)) return ['A row under "## Acceptance" has a proof and no criterion.'];
    const problem = says(proof) ? proofProblem(proof, tree) : 'is empty';
    return problem ? [`The proof for "${criterion}" ${problem}.`] : [];
  });
  return problems.length
    ? [
        ...problems,
        'A proof is a file on this branch in backticks, a command in backticks and what it ' +
          'printed, a link, or "By hand:" with what you did and saw.',
      ]
    : [];
}

export function checkTemplate(body, tree) {
  const found = sections(body);
  const problems = [];
  for (const heading of REQUIRED_HEADINGS) {
    const lines = found.get(heading.toLowerCase());
    if (!lines) problems.push(`Missing heading "## ${heading}".`);
    else if (heading === 'Acceptance') {
      problems.push(...acceptanceProblems(stripComments(lines.join('\n')), tree));
    } else if (!besidesLabels(stripComments(lines.join('\n')), [VERDICT, REVIEWED]).trim()) {
      problems.push(`"## ${heading}" is empty.`);
    }
  }
  return problems.length
    ? { level: 'error', message: problems.join(' ') }
    : { level: 'ok', message: 'Every part filled in, and each criterion has a proof.' };
}

// Screenshots in a PR description: markdown images, <img> tags and linked
// image files.
// Linked screenshots: an https address of an image file. Some agent sessions
// can't send image tags (their link to GitHub turns them into plain links), so
// a linked screenshot counts too. Each address counts once, whether it is
// linked or shown as an image.
const IMAGE_URL = /https:\/\/[^\s)`'"<>]+\.(?:png|jpe?g|gif|webp)\b/gi;
const HAS_IMAGE_URL = /https:\/\/[^\s)`'"<>]+\.(?:png|jpe?g|gif|webp)\b/i;
const IMAGE_TAG = /!\[[^\]]*\]\([^)]+\)|<img\s[^>]*>?/gi;

/** Screenshots in a text: distinct image addresses, plus image tags whose source isn't one. */
export function countScreenshots(text) {
  const urls = new Set((text.match(IMAGE_URL) || []).map((u) => u.toLowerCase()));
  const otherTags = (text.match(IMAGE_TAG) || []).filter((t) => !HAS_IMAGE_URL.test(t));
  return urls.size + otherTags.length;
}

// Before and after, in light and dark (AGENTS.md, Design).
export const MIN_UI_SCREENSHOTS = 4;

// Files that change how every screen looks: "No UI change" never applies to them.
const ALWAYS_VISIBLE = [
  /^packages\/ui\/tailwind\.config\.js$/,
  /^apps\/[^/]+\/(global\.css|tailwind\.config\.js)$/,
  /^apps\/[^/]+\/assets\//,
];

// A UI PR names the part of docs/design/README.md it follows (AGENTS.md, Design).
export function checkDesignLine(body, files, { isAgent }) {
  const ui = files.filter((f) => isUiPath(f.path));
  if (!isAgent || ui.length === 0) return { level: 'ok', message: 'No design line needed.' };
  if (/^design:[^\S\r\n]*\S/im.test(stripComments(body))) {
    return { level: 'ok', message: 'Design line present.' };
  }
  return {
    level: 'error',
    message:
      'UI files changed. Add a line "Design: <the part of docs/design/README.md this follows, ' +
      'and any place it could not>" to the description.',
  };
}

export function checkUiEvidence(body, files, { isAgent }) {
  const ui = files.filter((f) => isUiPath(f.path));
  if (!isAgent || ui.length === 0) return { level: 'ok', message: 'No UI evidence needed.' };
  const verification = stripComments(sections(body).get('verification')?.join('\n') ?? '');
  const visible = ui.some((f) => ALWAYS_VISIBLE.some((re) => re.test(f.path)));
  if (!visible && /^no ui change:[^\S\r\n]*\S/im.test(verification)) {
    return { level: 'ok', message: 'No UI change, with a reason.' };
  }
  const shots = countScreenshots(verification);
  if (shots >= MIN_UI_SCREENSHOTS) return { level: 'ok', message: 'UI screenshots present.' };
  return {
    level: 'error',
    message:
      `UI files changed (${ui.map((f) => f.path).join(', ')}). Show what members will see: ` +
      `at least ${MIN_UI_SCREENSHOTS} screenshots under "## Verification", before and after ` +
      'in light and dark (tools/ui-evidence/compare.js; AGENTS.md, Design), found ' +
      `${shots}. Only when nothing a member sees changes, a line "No UI change: <reason>".`,
  };
}

/**
 * A change that waits for the owner is written for him: his own template, filled in. The others may
 * use either form.
 */
export function checkDescription(body, kinds, tree) {
  const problems = ownerTemplateProblems(body);
  if (!kinds.length) {
    const shorter = checkTemplate(body, tree);
    return shorter.level === 'ok' || problems.length ? shorter : OWNER_FORM;
  }
  if (!problems.length) return OWNER_FORM;
  return {
    level: 'error',
    message:
      'This change waits for the owner, so the description takes his form ' +
      `(.github/PULL_REQUEST_TEMPLATE/owner-review.md). ${problems.join(' ')}`,
  };
}
const OWNER_FORM = { level: 'ok', message: "The owner's form, filled in." };

/** The CI jobs that check these files and that `npm run pr-ready` does not run. */
export function checksNotRun(paths) {
  const touches = (re) => paths.some((p) => re.test(p));
  return [
    [/^supabase\/(?!functions\/)|^scripts\/db\/|^tools\/db\//, 'db: npm run db:test'],
    [
      /^supabase\/functions\//,
      'functions: cd supabase/functions && deno lint && deno check . && deno test --allow-read=.',
    ],
    [
      /^(apps|packages|tools\/(release|ui-evidence))\/|^tools\/export-all\.js$|^package(-lock)?\.json$/,
      'build: npm run build',
    ],
    [
      /./,
      'secrets: gitleaks git --config .gitleaks.toml --ignore-gitleaks-allow --log-opts="--full-history --remerge-diff --text HEAD --" .',
    ],
  ]
    .filter(([re]) => touches(re))
    .map(([, check]) => check);
}

export function isAgentPr({ branch = '', author = '' }) {
  return /^(claude|agent|codex|opencode)\//.test(branch) || /\[bot\]$|^claude/i.test(author);
}

export function isDependabot(author = '') {
  return /^dependabot(\[bot\])?$/i.test(author);
}

/** `tree` is every file on the branch (filesAt in stack.mjs); only a check of the body reads it. */
export function runGates({ body, files, tree, branch, author, checkBody = true }) {
  const kinds = ownerKinds({ files, body, branch });
  const results = [
    ['Line limit', checkLineLimit(files)],
    ['Test line limit', checkTestLimit(files)],
    [
      'Owner review',
      {
        level: 'ok',
        message: kinds.length
          ? `Waits for the owner's press of Approve: ${describeKinds(kinds)}.`
          : 'Not needed.',
      },
    ],
  ];
  // Dependabot writes its own description; the template is for people and agents.
  if (isDependabot(author)) {
    results.push(['Template', { level: 'ok', message: 'Skipped for Dependabot.' }]);
    return results;
  }
  if (checkBody) {
    results.push(['Template', checkDescription(body, kinds, tree)]);
    results.push([
      'UI evidence',
      checkUiEvidence(body, files, { isAgent: isAgentPr({ branch, author }) }),
    ]);
    results.push([
      'Design line',
      checkDesignLine(body, files, { isAgent: isAgentPr({ branch, author }) }),
    ]);
  }
  return results;
}
