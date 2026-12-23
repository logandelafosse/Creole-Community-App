import { fireEvent } from '@testing-library/react-native';
import { Stack } from 'expo-router';
import { renderRouter, screen } from 'expo-router/testing-library';
import { Text } from 'react-native';

import { Placeholder, PlaceholderBack } from '@/components/Placeholder';

// Screens opened from another one get the kit's ScreenTop with a round Back
// button; tab and gate screens keep the large title (iris reskin).
function App() {
  return (
    <PlaceholderBack value>
      <Stack screenOptions={{ headerShown: false }} />
    </PlaceholderBack>
  );
}

describe('Placeholder screen tops', () => {
  test('outside the stack (tabs, gate) there is no Back, only the title', async () => {
    await renderRouter(
      { index: () => <Placeholder title={{ k: 'screens.settings.title' }} /> },
      { initialUrl: '/' },
    );
    expect(await screen.findByRole('header', { name: 'Settings' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Back' })).toBeNull();
  });

  test('opened directly, Back goes Home', async () => {
    await renderRouter(
      {
        _layout: App,
        home: () => <Text>Home screen</Text>,
        settings: () => <Placeholder title={{ k: 'screens.settings.title' }} />,
      },
      { initialUrl: '/settings' },
    );
    fireEvent.press(await screen.findByRole('button', { name: 'Back' }));
    expect(await screen.findByText('Home screen')).toBeTruthy();
  });
});
