import { fireEvent, render, screen } from '@testing-library/react-native';
import { StyleSheet } from 'react-native';

import { CoveredPhoto } from '../native';

const onRetry = jest.fn();
const photo = (uri: string | null, wait: 'loading' | 'failed' | 'gone' = 'loading') => (
  <CoveredPhoto
    uri={uri}
    shape={0.75}
    wait={wait}
    label="A photo"
    showLabel="Show"
    loading="Loading"
    missing="Gone"
    failed="Not loaded"
    retryLabel="Try again"
    onRetry={onRetry}
  />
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

  test('with no link yet it is loading, and shows the photo when the link arrives', async () => {
    const view = await render(photo(null));
    await show();
    expect(screen.getByLabelText('Loading')).toBeTruthy();
    expect(screen.queryByText('Gone')).toBeNull();
    expect(screen.queryByText('Not loaded')).toBeNull();
    await view.rerender(photo('https://a.test/1.jpg'));
    expect(screen.getByRole('image')).toBeTruthy();
  });

  test('a photo that is gone says so, with nothing to try again', async () => {
    await render(photo(null, 'gone'));
    await show();
    expect(screen.getByText('Gone')).toBeTruthy();
    expect(screen.queryByRole('button')).toBeNull();
  });

  test('a link that could not be asked for can be asked for again', async () => {
    onRetry.mockClear();
    await render(photo(null, 'failed'));
    await show();
    expect(screen.getByText('Not loaded')).toBeTruthy();
    expect(screen.queryByText('Gone')).toBeNull();
    await fireEvent.press(screen.getByRole('button', { name: 'Try again' }));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  test('a photo that does not load says so, and is tried again on a press or with a new link', async () => {
    const view = await render(photo('https://a.test/1.jpg'));
    await show();
    await fireEvent(screen.getByRole('image'), 'error');
    expect(screen.getByText('Not loaded')).toBeTruthy();
    expect(screen.queryByText('Gone')).toBeNull();
    await fireEvent.press(screen.getByRole('button', { name: 'Try again' }));
    expect(screen.getByRole('image').props.source.uri).toBe('https://a.test/1.jpg');
    await fireEvent(screen.getByRole('image'), 'error');
    await view.rerender(photo('https://a.test/2.jpg'));
    expect(screen.getByRole('image').props.source.uri).toBe('https://a.test/2.jpg');
  });
});
