import fs from 'node:fs';
import path from 'node:path';

import { MAX_TABS, SECTIONS, TAB_BAR } from '@/navigation/tabs';

const app = path.join(__dirname, '..', 'app');

// The route list from the architecture (section 4.1) and tech spec (4.16),
// with English segment names.
const ROUTES = [
  '_layout',
  'index',
  '(gate)/_layout',
  ...[
    'language',
    'sign-in',
    'age',
    'invite',
    'approval',
    'rules',
    'profile',
    'suggestions',
    'deletion',
  ].map((r) => `(gate)/${r}`),
  '(app)/_layout',
  '(app)/(tabs)/_layout',
  ...SECTIONS.map((s) => `(app)/(tabs)/${s}`),
  ...[
    'compose',
    'post/[id]',
    'conversation/[id]',
    'actor/[id]',
    'actor/edit/[id]',
    'actor/claim/[id]',
    'directory',
    'people',
    'group/[id]',
    'group/new',
    'group/manage/[id]',
    'group-chat/new',
    'event/[id]',
    'resource/[id]',
    'learning',
    'event/new',
    'event/edit/[id]',
    'settings',
    'delete-account',
    'notifications',
    'moderation/queue',
    'moderation/case/[id]',
    'moderation/claims',
    'admin/index',
    'admin/log',
    'admin/word-filter',
    'admin/rules',
  ].map((r) => `(app)/${r}`),
];

test.each(ROUTES)('route %s exists', (route) => {
  expect(fs.existsSync(path.join(app, `${route}.tsx`))).toBe(true);
});

// Only the gate and the entry point live outside the (app) group, whose layout
// keeps every other screen from showing until the account is allowed in.
// +native-intent is not a screen: it turns incoming links into routes (K61).
// +not-found shows nothing: it sends an unknown address to the entry point (K104).
// feedback/ is open to members, visitors and accounts at the gate (PRD 3.2):
// it shows no member content and reads nothing behind the gate.
test('every screen outside the gate is inside the guarded (app) group', () => {
  const top = fs.readdirSync(app).sort();
  expect(top).toEqual([
    '(app)',
    '(gate)',
    '+native-intent.tsx',
    '+not-found.tsx',
    '_layout.tsx',
    'feedback',
    'index.tsx',
  ]);
});

test('the tab bar has five tabs at most, each a known section', () => {
  expect(TAB_BAR.length).toBeLessThanOrEqual(MAX_TABS);
  for (const tab of TAB_BAR) expect(SECTIONS).toContain(tab.name);
  expect(new Set(TAB_BAR.map((t) => t.name)).size).toBe(TAB_BAR.length);
});
