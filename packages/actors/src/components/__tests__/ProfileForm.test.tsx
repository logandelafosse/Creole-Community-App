import { fireEvent, render, screen } from '@testing-library/react-native';
import { useState } from 'react';

import {
  clippingRisks,
  smallTouchTargets,
  unlabeledControls,
} from '../../../../../tools/jest/a11y-helpers';
import { draftOf, type ProfileDraft, type ProfileErrors } from '../../index';
import { ProfileForm } from '../../native';

type Extra = {
  errors?: ProfileErrors;
  formError?: string;
  photoUri?: string;
  photoError?: string;
  onSubmit?: (draft: ProfileDraft) => void;
  onSecondary?: () => void;
  start?: ProfileDraft;
};

function Harness({ errors, formError, photoUri, photoError, onSubmit, onSecondary, start }: Extra) {
  const [draft, setDraft] = useState(start ?? draftOf(null));
  return (
    <ProfileForm
      draft={draft}
      onChange={setDraft}
      errors={errors}
      formError={formError}
      photoUri={photoUri}
      photoError={photoError}
      onPickPhoto={jest.fn()}
      onRemovePhoto={() => setDraft({ ...draft, avatarMediaId: null })}
      submitLabel="Continue"
      onSubmit={() => onSubmit?.(draft)}
      secondaryLabel={onSecondary ? 'Skip for now' : undefined}
      onSecondary={onSecondary}
    />
  );
}

describe('ProfileForm', () => {
  test('edits every field and hands the draft to the screen', async () => {
    const onSubmit = jest.fn();
    await render(<Harness onSubmit={onSubmit} />);
    await fireEvent.changeText(screen.getByLabelText('Name'), 'Rosa');
    await fireEvent.changeText(screen.getByLabelText('A few words about you'), 'Hello');
    await fireEvent.changeText(screen.getByLabelText('Parish or city'), 'St. Landry');
    await fireEvent.press(screen.getByTestId('profile-language-lou'));
    await fireEvent.press(screen.getByTestId('profile-language-en'));
    await fireEvent.press(screen.getByTestId('profile-language-en'));
    await fireEvent.press(screen.getByTestId('profile-level-learning'));
    await fireEvent.press(screen.getByLabelText('Continue'));
    expect(onSubmit).toHaveBeenCalledWith({
      displayName: 'Rosa',
      bio: 'Hello',
      place: 'St. Landry',
      languages: ['lou'],
      kvLevel: 'learning',
      avatarMediaId: null,
    });
  });

  test('marks the chosen language and level for screen readers', async () => {
    await render(<Harness start={{ ...draftOf(null), languages: ['fr'], kvLevel: 'fluent' }} />);
    expect(screen.getByTestId('profile-language-fr')).toBeChecked();
    expect(screen.getByTestId('profile-language-es')).not.toBeChecked();
    expect(screen.getByTestId('profile-level-fluent')).toBeChecked();
    await fireEvent.press(screen.getByTestId('profile-level-none'));
    expect(screen.getByTestId('profile-level-none')).toBeChecked();
  });

  test('shows field, photo and form errors', async () => {
    await render(
      <Harness
        errors={{ displayName: 'required', bio: 'too_long' }}
        photoError="too_large"
        formError="network"
      />,
    );
    expect(screen.getByText('Enter your name.')).toBeTruthy();
    expect(screen.getByText('This is too long. Keep it to 500 characters.')).toBeTruthy();
    expect(screen.getByText('That photo is too large. Try a smaller one.')).toBeTruthy();
    expect(screen.getByText(/You seem to be offline/)).toBeTruthy();
  });

  test('offers to add a photo, then to change or remove it', async () => {
    const { rerender } = await render(<Harness />);
    expect(screen.getByLabelText('Add a photo')).toBeTruthy();
    expect(screen.queryByLabelText('Remove photo')).toBeNull();
    await rerender(<Harness photoUri="file:///a.jpg" />);
    expect(screen.getByLabelText('Change photo')).toBeTruthy();
    expect(screen.getByLabelText('Remove photo')).toBeTruthy();
  });

  test('shows the second action only when given', async () => {
    const onSecondary = jest.fn();
    const { rerender } = await render(<Harness />);
    expect(screen.queryByLabelText('Skip for now')).toBeNull();
    await rerender(<Harness onSecondary={onSecondary} />);
    await fireEvent.press(screen.getByLabelText('Skip for now'));
    expect(onSecondary).toHaveBeenCalled();
  });

  test('every control is named and large enough, and no text can clip at the largest size', async () => {
    const { toJSON } = await render(
      <Harness
        start={{ ...draftOf(null), displayName: 'Rosa' }}
        photoUri="file:///a.jpg"
        errors={{ displayName: 'too_long' }}
        formError="network"
        onSecondary={jest.fn()}
      />,
    );
    const tree = toJSON() as never;
    expect(unlabeledControls(tree)).toEqual([]);
    expect(smallTouchTargets(tree)).toEqual([]);
    expect(clippingRisks(tree)).toEqual([]);
  });
});
