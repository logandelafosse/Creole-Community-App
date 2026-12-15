// PR shape rules. Change limits here only.
import { isProductionPath, isUiPath } from './repo.mjs';

export const PRODUCTION_LINE_LIMIT = 1000;
export const PRODUCTION_LINE_WARN = 250;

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

const EVIDENCE = [
  /!\[[^\]]*\]\([^)]+\)/, // markdown image
  /<img\s/i,
  /https?:\/\/\S+\.(png|jpe?g|gif|webp|mp4|mov|webm)\b/i,
  /https?:\/\/github\.com\/user-attachments\/\S+/i,
  /^no ui change:\s*\S/im,
  // The agent downloaded the CI `ui-screenshots` artifact and says what it saw.
  /^ui screenshots:\s*\S/im,
];

export function checkUiEvidence(body, files, { isAgent }) {
  const ui = files.filter((f) => isUiPath(f.path));
  if (!isAgent || ui.length === 0) return { level: 'ok', message: 'No UI evidence needed.' };
  const verification = sections(body).get('verification')?.join('\n') ?? '';
  if (EVIDENCE.some((re) => re.test(stripComments(verification)))) {
    return { level: 'ok', message: 'UI evidence present.' };
  }
  return {
    level: 'error',
    message:
      `UI files changed (${ui.map((f) => f.path).join(', ')}). Add a screenshot or recording ` +
      'under "## Verification", a line "UI screenshots: <what the CI screenshots show>" ' +
      'after reviewing the ui-screenshots artifact, or a line "No UI change: <reason>".',
  };
}

export function isAgentPr({ branch = '', author = '' }) {
  return /^(claude|agent|codex|opencode)\//.test(branch) || /\[bot\]$|^claude/i.test(author);
}

export function runGates({ body, files, branch, author, checkBody = true }) {
  const results = [['Line limit', checkLineLimit(files)]];
  if (checkBody) {
    results.push(['Template', checkTemplate(body)]);
    results.push([
      'UI evidence',
      checkUiEvidence(body, files, { isAgent: isAgentPr({ branch, author }) }),
    ]);
  }
  return results;
}
