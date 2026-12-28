// PR shape rules. Change limits here only.
import { namedPaths, OWNER_FILES } from './protected.mjs';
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
  'Scope',
  'Tradeoffs',
  'Blast Radius',
  'Verification',
];

// files: [{ path, added, deleted }] as from `git diff --numstat`.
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

export function checkTemplate(body) {
  const found = sections(body);
  const problems = [];
  for (const heading of REQUIRED_HEADINGS) {
    const lines = found.get(heading.toLowerCase());
    if (!lines) problems.push(`Missing heading "## ${heading}".`);
    else if (!stripComments(lines.join('\n'))) problems.push(`"## ${heading}" is empty.`);
  }
  return problems.length
    ? { level: 'error', message: problems.join(' ') }
    : { level: 'ok', message: 'Template headings present.' };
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
 * A change to a file only the owner decides about says that the owner approved it. It asks every
 * pull request, since agents open theirs from any branch name and with the owner's account.
 * Without a description to read (body null) it only warns.
 */
export function checkProtectedFiles(body, files) {
  const changed = files
    .flatMap((f) => namedPaths(f.path))
    .filter((p) => OWNER_FILES.some((o) => o.test(p)));
  if (!changed.length) return { level: 'ok', message: 'No protected file changed.' };
  if (/^owner approved:[^\S\r\n]*\S/im.test(stripComments(body || ''))) {
    return { level: 'ok', message: `Protected files changed, with the owner's approval named.` };
  }
  return {
    level: body === null ? 'warn' : 'error',
    message:
      `Protected files changed (${changed.join(', ')}). They need the owner's yes: add a line ` +
      '"Owner approved: <what the owner said, and when>" to the description, or leave them out.',
  };
}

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

export function runGates({ body, files, branch, author, checkBody = true }) {
  const results = [
    ['Line limit', checkLineLimit(files)],
    ['Test line limit', checkTestLimit(files)],
  ];
  // Dependabot writes its own description; the template is for people and agents. A person reads
  // each of its pull requests, and pstack's version also needs the owner's yes in words.
  if (isDependabot(author)) {
    const pstack = files.filter((f) => namedPaths(f.path).includes('.agents/pstack.json'));
    if (pstack.length) {
      results.push(['Protected files', checkProtectedFiles(checkBody ? body : null, pstack)]);
    }
    results.push(['Template', { level: 'ok', message: 'Skipped for Dependabot.' }]);
    return results;
  }
  results.push(['Protected files', checkProtectedFiles(checkBody ? body : null, files)]);
  if (checkBody) {
    results.push(['Template', checkTemplate(body)]);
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
