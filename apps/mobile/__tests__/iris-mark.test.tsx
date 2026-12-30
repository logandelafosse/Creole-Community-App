import { render, screen } from '@testing-library/react-native';
import { colorScheme } from 'nativewind';
import { act } from 'react';
import { SafeAreaProvider } from 'react-native-safe-area-context';

import { IrisMark } from '@/components/IrisMark';
import { Placeholder } from '@/components/Placeholder';
import { AppHeader } from '@/navigation/AppHeader';

jest.mock('expo-router', () => ({ router: { push: jest.fn() } }));

const area = {
  frame: { x: 0, y: 0, width: 390, height: 844 },
  insets: { top: 0, left: 0, right: 0, bottom: 0 },
};

// The iris from the app icon is the app's one drawing (Logan, 2026-12-23).
describe('the iris', () => {
  test('the tab header shows the iris beside the app name, hidden from screen readers', async () => {
    await render(
      <SafeAreaProvider initialMetrics={area}>
        <AppHeader />
      </SafeAreaProvider>,
    );
    const iris = screen.getByTestId('iris-mark', { includeHiddenElements: true });
    expect(iris.props.accessibilityElementsHidden).toBe(true);
    expect(screen.getByRole('header', { name: 'Nouzòt' })).toBeTruthy();
  });

  test('the first steps in show the large iris and the name above the title', async () => {
    await render(
      <SafeAreaProvider initialMetrics={area}>
        <Placeholder hero title={{ k: 'screens.gate.language.title' }} />
      </SafeAreaProvider>,
    );
    const iris = screen.getByTestId('iris-mark', { includeHiddenElements: true });
    expect(iris.props.style).toMatchObject({ width: 120, height: 120 });
    expect(screen.getByText('Nouzòt')).toBeTruthy();
    expect(screen.getByRole('header', { name: 'Language' })).toBeTruthy();
  });

  test('other screens have no iris', async () => {
    await render(
      <SafeAreaProvider initialMetrics={area}>
        <Placeholder title={{ k: 'screens.gate.language.title' }} />
      </SafeAreaProvider>,
    );
    expect(screen.queryByTestId('iris-mark', { includeHiddenElements: true })).toBeNull();
  });

  test("dark mode shows the icon's dark colours, so the leaves stay clear", async () => {
    await render(<IrisMark size={34} />);
    const iris = () => screen.getByTestId('iris-mark', { includeHiddenElements: true });
    const light = iris().props.source;
    await act(async () => colorScheme.set('dark'));
    expect(iris().props.source).not.toEqual(light);
    await act(async () => colorScheme.set('light'));
    expect(iris().props.source).toEqual(light);
  });
});
