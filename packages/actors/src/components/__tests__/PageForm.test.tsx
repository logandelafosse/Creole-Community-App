import { fireEvent, render, screen } from '@testing-library/react-native';
import { useState } from 'react';

import { unlabeledControls } from '../../../../../tools/jest/a11y-helpers';
import { pageDraftOf, type Actor, type PageDraft, type PageErrors } from '../../index';
import { PageForm } from '../../native';

const page: Actor = {
  id: 'p1',
  kind: 'page',
  name: 'Café Kréyòl',
  avatarMediaId: null,
  bio: null,
  place: null,
  languages: [],
  kvLevel: null,
  professions: [],
  description: null,
  organizationType: 'food',
  contact: {},
  links: [],
  hours: { mon: '8-5' },
  claimed: false,
};

function Harness(props: { errors?: PageErrors; onSubmit: (d: PageDraft) => void }) {
  const [draft, setDraft] = useState(pageDraftOf(page));
  return (
    <PageForm
      draft={draft}
      onChange={setDraft}
      types={['cultural', 'food', 'brand_new']}
      errors={props.errors}
      submitLabel="Save changes"
      onSubmit={() => props.onSubmit(draft)}
    />
  );
}

describe('PageForm', () => {
  test('edits the fields and hands the draft to the screen', async () => {
    const onSubmit = jest.fn();
    const { toJSON } = await render(<Harness onSubmit={onSubmit} />);
    expect(unlabeledControls(toJSON() as never)).toEqual([]);
    expect(screen.getByText('brand_new')).toBeTruthy();
    await fireEvent.changeText(screen.getByLabelText('Name'), 'Café Lafayette');
    await fireEvent.press(screen.getByTestId('page-type-cultural'));
    await fireEvent.changeText(screen.getByLabelText('Email'), 'hi@example.org');
    await fireEvent.changeText(screen.getByLabelText('Tuesday'), '9-1');
    await fireEvent.press(screen.getByTestId('page-save'));
    expect(onSubmit).toHaveBeenCalledWith(
      expect.objectContaining({
        name: 'Café Lafayette',
        organizationType: 'cultural',
        contact: expect.objectContaining({ email: 'hi@example.org' }),
        hours: expect.objectContaining({ mon: '8-5', tue: '9-1' }),
      }),
    );
  });

  test('shows field errors', async () => {
    await render(<Harness errors={{ name: 'required', links: 'invalid' }} onSubmit={jest.fn()} />);
    expect(screen.getByText('Enter a name.')).toBeTruthy();
    expect(screen.getByText("This doesn't look right. Check it and try again.")).toBeTruthy();
  });

  test('says when there are too many links', async () => {
    await render(<Harness errors={{ links: 'too_many' }} onSubmit={jest.fn()} />);
    expect(screen.getByText('Too many links. A page can have up to ten.')).toBeTruthy();
  });
});
