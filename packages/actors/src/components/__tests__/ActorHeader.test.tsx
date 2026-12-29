import { render, screen } from '@testing-library/react-native';
import { Text } from 'react-native';

import type { Actor } from '../../index';
import { ActorHeader } from '../../native';

const member: Actor = {
  id: 'a1',
  kind: 'member',
  name: 'Rosa',
  avatarMediaId: null,
  bio: 'I teach at the library.',
  place: 'Lafayette',
  languages: ['lou', 'en', 'xx'],
  kvLevel: 'learning',
  professions: ['plumber', 'musician'],
  description: null,
  organizationType: null,
  contact: {},
  links: [],
  hours: {},
  claimed: false,
};

describe('ActorHeader', () => {
  test('shows who the member is', async () => {
    await render(
      <ActorHeader actor={member}>
        <Text>counts</Text>
      </ActorHeader>,
    );
    expect(screen.getByRole('header', { name: 'Rosa' })).toBeTruthy();
    expect(screen.getByText('Lafayette')).toBeTruthy();
    expect(screen.getByText('Plumber, Musician')).toBeTruthy();
    expect(screen.getByText('I teach at the library.')).toBeTruthy();
    expect(screen.getByText('English')).toBeTruthy();
    expect(screen.getByText('Learning')).toBeTruthy();
    expect(screen.queryByText('xx')).toBeNull();
    expect(screen.getByText('counts')).toBeTruthy();
  });

  test('leaves out empty fields and shows a page description', async () => {
    await render(
      <ActorHeader
        actor={{
          ...member,
          kind: 'page',
          name: null,
          bio: 'not shown',
          place: null,
          languages: [],
          professions: [],
          kvLevel: null,
          description: 'A dance hall in Eunice.',
        }}
      />,
    );
    expect(screen.getByRole('header', { name: 'No name' })).toBeTruthy();
    expect(screen.getByText('A dance hall in Eunice.')).toBeTruthy();
    expect(screen.queryByText('not shown')).toBeNull();
    expect(screen.queryByText('Lafayette')).toBeNull();
    expect(screen.queryByTestId('actor-professions')).toBeNull();
  });
});
