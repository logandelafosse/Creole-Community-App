import { areaForPath } from '../index';

test.each([
  ['/home', 'home'],
  ['/news', 'news'],
  ['/events', 'events'],
  ['/event/e1', 'events'],
  ['/event/edit/e1', 'events'],
  ['/library', 'library'],
  ['/resource/r1', 'library'],
  ['/community', 'community'],
  ['/community-rules', 'community'],
  ['/group/g1', 'community'],
  ['/directory', 'community'],
  ['/messages', 'messages'],
  ['/conversation/c1', 'messages'],
  ['/group-chat/new', 'messages'],
  ['/actor/a1', 'profile'],
  ['/edit-profile', 'profile'],
  ['/settings', 'settings'],
  ['/delete-account', 'settings'],
  ['/sign-in', 'sign_in'],
  // Route groups and a query are skipped.
  ['/(app)/(tabs)/news', 'news'],
  ['/messages?tab=requests', 'messages'],
])('%s is %s', (path, area) => {
  expect(areaForPath(path)).toBe(area);
});

test.each([
  '/',
  '',
  '/post/p1',
  '/compose',
  '/admin',
  '/moderation/queue',
  '/constructor',
  '/toString',
])('%s maps to no part, so "Where in the app?" stays unset', (path) => {
  expect(areaForPath(path)).toBeNull();
});
