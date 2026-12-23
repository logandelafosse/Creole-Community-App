import { act, fireEvent } from '@testing-library/react-native';
import { router, Stack } from 'expo-router';
import { renderRouter, screen } from 'expo-router/testing-library';
import { Text } from 'react-native';

import { Placeholder, PlaceholderBack } from '@/components/Placeholder';

// Kept in its own file: expo-router's test store carries navigation from one
// renderRouter to the next. Screens opened from another one get the kit's ScreenTop with a round Back
// button; tab and gate screens keep the large title (iris reskin).
function App() {
  return (
    <PlaceholderBack value>
      <Stack screenOptions={{ headerShown: false }} />
    </PlaceholderBack>
  );
}

describe('Placeholder Back', () => {
  test('a stack screen has Back, which returns to the screen before', async () => {
    await renderRouter(
      {
        _layout: App,
        index: () => <Text>Home screen</Text>,
        settings: () => <Placeholder title={{ k: 'screens.settings.title' }} />,
      },
      { initialUrl: '/' },
    );
    await act(() => router.push('/settings'));
    expect(await screen.findByRole('header', { name: 'Settings' })).toBeTruthy();
    fireEvent.press(screen.getByRole('button', { name: 'Back' }));
    expect(await screen.findByText('Home screen')).toBeTruthy();
  });
});
