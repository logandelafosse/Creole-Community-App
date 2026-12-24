// The kit's useColorScheme follows what the dark: classes follow: NativeWind's
// scheme on phones, the class on <html> on the web.
import { act, render, screen } from '@testing-library/react-native';
import { colorScheme } from 'nativewind';
import * as React from 'react';
import { Text } from 'react-native';

test('on a phone it is the scheme NativeWind draws with, and changes with it', async () => {
  const { useColorScheme } = jest.requireActual<typeof import('../colorScheme')>('../colorScheme');
  const Scheme = () => <Text>{useColorScheme()}</Text>;
  await render(<Scheme />);
  expect(screen.getByText('light')).toBeTruthy();
  await act(async () => colorScheme.set('dark'));
  expect(screen.getByText('dark')).toBeTruthy();
  await act(async () => colorScheme.set('light'));
  expect(screen.getByText('light')).toBeTruthy();
});

describe('on the web', () => {
  const g = globalThis as Record<string, unknown>;
  const classes = new Set<string>();
  let changed: (() => void) | null = null;

  beforeEach(() => {
    classes.clear();
    g.document = { documentElement: { classList: { contains: (c: string) => classes.has(c) } } };
    g.MutationObserver = class {
      constructor(onChange: () => void) {
        changed = onChange;
      }
      observe() {}
      disconnect() {
        changed = null;
      }
    };
  });
  afterEach(() => {
    delete g.document;
    delete g.MutationObserver;
  });

  test('it is the dark class on <html>, whatever the browser prefers', async () => {
    let web!: typeof import('../colorScheme');
    jest.isolateModules(() => {
      // The same React as the renderer's, or the hook has no component to run in.
      jest.doMock('react', () => React);
      const { Platform } = jest.requireActual('react-native');
      jest.doMock('react-native', () => ({ Platform: { ...Platform, OS: 'web' } }));
      jest.doMock('nativewind', () => ({
        useColorScheme: () => {
          throw new Error('not on the web');
        },
      }));
      // Loaded anew, with this test's mocks.
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      web = require('../colorScheme');
    });
    const Scheme = () => <Text>{web.useColorScheme()}</Text>;
    const { unmount } = await render(<Scheme />);
    expect(screen.getByText('light')).toBeTruthy();
    classes.add('dark');
    await act(async () => changed?.());
    expect(screen.getByText('dark')).toBeTruthy();
    await unmount();
    expect(changed).toBeNull();
  });
});
