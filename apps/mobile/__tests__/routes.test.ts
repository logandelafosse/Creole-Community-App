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
  ...['language', 'sign-in', 'age', 'invite', 'approval', 'rules', 'profile', 'suggestions'].map(
    (r) => `(gate)/${r}`,
  ),
  '(tabs)/_layout',
  ...SECTIONS.map((s) => `(tabs)/${s}`),
  'compose',
  'post/[id]',
  'actor/[id]',
  'group/[id]',
  'event/[id]',
  'settings',
  'notifications',
  'moderation/queue',
  'moderation/case/[id]',
  'moderation/claims',
  'admin/index',
];

test.each(ROUTES)('route %s exists', (route) => {
  expect(fs.existsSync(path.join(app, `${route}.tsx`))).toBe(true);
});

test('the tab bar has five tabs at most, each a known section', () => {
  expect(TAB_BAR.length).toBeLessThanOrEqual(MAX_TABS);
  for (const tab of TAB_BAR) expect(SECTIONS).toContain(tab.name);
  expect(new Set(TAB_BAR.map((t) => t.name)).size).toBe(TAB_BAR.length);
});
