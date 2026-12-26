import { render, screen } from '@testing-library/react-native';
import { HeaderHeightContext } from 'expo-router/react-navigation';
import type { ReactElement } from 'react';
import { Text } from 'react-native';

import { keyboardRoom, onPhone, PHONES } from '../../../tools/jest/keyboard-helpers';

import LibraryScreen from '../app/(app)/(tabs)/library';
import { Placeholder } from '@/components/Placeholder';
import { Composer } from '@/compose/Composer';
import { composeStore } from '@/compose/draft';
import { NewEvent } from '@/events/NewEvent';
import { GroupsBrowser } from '@/groups/GroupsBrowser';
import { NewGroup } from '@/groups/NewGroup';
import { NewGroupChat } from '@/messages/NewGroupChat';

afterEach(() => jest.restoreAllMocks());

const noop = () => undefined;
const storage = { getItem: async () => null, setItem: async () => {}, removeItem: async () => {} };

// Every form that scrolls. Its fields don't matter here: the room is the screen's.
const FORMS: [string, ReactElement][] = [
  [
    'screen-scroll',
    <Placeholder key="p" title={{ k: 'screens.settings.title' }}>
      <Text>Last field</Text>
    </Placeholder>,
  ],
  [
    'compose-scroll',
    <Composer
      key="c"
      client={null}
      store={composeStore(storage)}
      onDone={noop}
      onUnsure={noop}
      onCancel={noop}
      onBackground={() => noop}
    />,
  ],
  [
    'event-new-scroll',
    <NewEvent
      key="e"
      client={null}
      onCreated={noop}
      onOpen={noop}
      onUnsure={noop}
      onCancel={noop}
    />,
  ],
  [
    'group-new-scroll',
    <NewGroup key="g" client={null} onCreated={noop} onUnsure={noop} onCancel={noop} />,
  ],
  [
    'group-chat-new-scroll',
    <NewGroupChat key="m" client={null} onCreated={noop} onCancel={noop} />,
  ],
];

const CASES = FORMS.flatMap(([id, form]) => PHONES.map(([os]) => [id, os, form] as const));

// The room is made once on each phone: the scroll view's insets on iOS (a prop
// Android ignores), padding on Android.
test.each(CASES)('%s, %s: a form screen makes room for the keyboard once', async (id, os, form) => {
  onPhone(os);
  await render(form);
  expect(screen.getByTestId(id).props.automaticallyAdjustKeyboardInsets).toBe(true);
  expect(await keyboardRoom(`${id}-room`, os)).toBe(os === 'android' ? 300 : 0);
});

// 'handled': with the keyboard up, the first tap on a button presses it.
test.each(FORMS)('%s: one tap reaches a button while the keyboard is up', async (id, form) => {
  await render(form);
  expect(screen.getByTestId(id).props.keyboardShouldPersistTaps).toBe('handled');
});

// The tabs with a search box lie between the app header and the tab bar. Here the
// header ends at 90 and the bar starts at 740, over a keyboard at 500.
test.each([
  [
    'community-scroll-room',
    <GroupsBrowser key="g" client={null} onOpenGroup={noop} onEvents={noop} onStartGroup={noop} />,
  ],
  ['library-room', <LibraryScreen key="l" />],
])('%s: a search tab makes room below its results', async (id, tab) => {
  onPhone('android');
  await render(<HeaderHeightContext value={90}>{tab}</HeaderHeightContext>);
  expect(await keyboardRoom(id, 'android', { y: 0, bottom: 650 })).toBe(240);
});
