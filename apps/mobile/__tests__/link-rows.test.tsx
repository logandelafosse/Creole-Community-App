import { fireEvent, render, screen } from '@testing-library/react-native';

import { LinkRows } from '@/settings/LinkRows';

// Settings rows that open another screen share one card, as in Help and feedback.
test('each row is a named button that opens its screen', async () => {
  const edit = jest.fn();
  const rules = jest.fn();
  await render(
    <LinkRows
      rows={[
        { title: { k: 'screens.settings.editProfile' }, icon: 'person-outline', onPress: edit },
        { title: { k: 'screens.settings.rules' }, icon: 'book-outline', onPress: rules },
      ]}
    />,
  );
  await fireEvent.press(screen.getByRole('button', { name: 'Edit profile' }));
  await fireEvent.press(screen.getByRole('button', { name: 'Community rules' }));
  expect(edit).toHaveBeenCalled();
  expect(rules).toHaveBeenCalled();
});
