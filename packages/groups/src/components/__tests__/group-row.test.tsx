import { fireEvent, render, screen } from '@testing-library/react-native';

import { smallTouchTargets, unlabeledControls } from '../../../../../tools/jest/a11y-helpers';
import type { GroupCard } from '../../index';
import { GroupRow } from '../../native';

const group: GroupCard = {
  id: 'g1',
  name: 'Fiddle Circle',
  description: 'Tunes on Tuesdays.',
  photoMediaId: null,
  visibility: 'private',
  joinPolicy: 'approval',
  memberCount: 12,
  myRole: null,
};

describe('GroupRow', () => {
  test('shows the card and opens the group', async () => {
    const onOpen = jest.fn();
    const view = await render(<GroupRow group={group} onOpen={onOpen} />);
    const row = screen.getByRole('button', {
      name: 'Fiddle Circle, Private group, Members: 12',
    });
    expect(screen.getByText('Tunes on Tuesdays.')).toBeTruthy();
    await fireEvent.press(row);
    expect(onOpen).toHaveBeenCalled();
    expect(unlabeledControls(view.toJSON())).toEqual([]);
    expect(smallTouchTargets(view.toJSON())).toEqual([]);
  });

  test('says when I belong to a public group', async () => {
    await render(
      <GroupRow
        group={{ ...group, visibility: 'public', myRole: 'organizer', description: null }}
        onOpen={() => undefined}
      />,
    );
    expect(
      screen.getByRole('button', { name: 'Fiddle Circle, Public group, Members: 12, Organizer' }),
    ).toBeTruthy();
  });
});
