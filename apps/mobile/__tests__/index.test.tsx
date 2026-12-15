import { render, screen } from '@testing-library/react-native';

import Index from '../app/index';

test('the placeholder screen renders a heading', async () => {
  await render(<Index />);
  expect(screen.getByRole('header')).toBeTruthy();
});
