import { fireEvent, render, screen } from '@testing-library/react-native';
import { StyleSheet } from 'react-native';

import { CoveredPhoto } from '../native';

const photo = (uri: string | null) => (
  <CoveredPhoto uri={uri} shape={0.75} label="A photo" showLabel="Show" missing="Gone" />
);
const show = () => fireEvent.press(screen.getByRole('button', { name: 'Show' }));

describe('CoveredPhoto', () => {
  test('loads nothing until it is shown, then shows whole with its description', async () => {
    await render(photo('https://a.test/1.jpg'));
    expect(screen.queryByRole('image')).toBeNull();
    await show();
    const image = screen.getByRole('image', { name: 'A photo' });
    expect(image.props.source).toEqual({ uri: 'https://a.test/1.jpg' });
    expect(StyleSheet.flatten(image.props.style).aspectRatio).toBe(0.75);
    expect(screen.queryByRole('button')).toBeNull();
  });

  test('with no link it says so, and shows the photo when the link arrives', async () => {
    const view = await render(photo(null));
    await show();
    expect(screen.getByText('Gone')).toBeTruthy();
    await view.rerender(photo('https://a.test/1.jpg'));
    expect(screen.getByRole('image')).toBeTruthy();
  });

  test('a link that fails says so, and a new link is tried', async () => {
    const view = await render(photo('https://a.test/1.jpg'));
    await show();
    await fireEvent(screen.getByRole('image'), 'error');
    expect(screen.getByText('Gone')).toBeTruthy();
    await view.rerender(photo('https://a.test/2.jpg'));
    expect(screen.getByRole('image').props.source.uri).toBe('https://a.test/2.jpg');
  });
});
