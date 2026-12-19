// K100: the screens no other test renders, checked as the rest are: every
// control named and at least 44 points, and no text that can't grow.
import { render, screen } from '@testing-library/react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';

import { expectAccessible } from '../../../tools/jest/a11y-helpers';

import ClosedScreen from '../app/(gate)/closed';
import LanguageScreen from '../app/(gate)/language';
import { GateError, GateWait } from '@/gate/GateViews';

const screens = {
  language: <LanguageScreen />,
  closed: <ClosedScreen />,
  'gate wait': <GateWait />,
  'gate error': <GateError code="network" onRetry={() => {}} />,
};

test.each(Object.entries(screens))('the %s screen', async (_name, element) => {
  await render(<SafeAreaProvider>{element}</SafeAreaProvider>);
  expect(screen.toJSON()).toBeTruthy();
  expectAccessible(screen.toJSON() as never);
});
