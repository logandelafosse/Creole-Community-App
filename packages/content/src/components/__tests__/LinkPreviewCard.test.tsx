import { fireEvent, render, screen } from '@testing-library/react-native';

import { smallTouchTargets, unlabeledControls } from '../../../../../tools/jest/a11y-helpers';
import type { LinkPreview } from '../../index';
import { LinkPreviewCard } from '../../native';

const preview: LinkPreview = {
  url: 'https://example.com/a',
  title: 'Gumbo night',
  imageUrl: 'https://example.com/g.jpg',
  siteName: 'Example Kitchen',
};

describe('LinkPreviewCard', () => {
  test('shows the page title, site and image, and lets the author remove it', async () => {
    const onRemove = jest.fn();
    const view = await render(<LinkPreviewCard preview={preview} onRemove={onRemove} />);
    expect(screen.getByText('Gumbo night')).toBeTruthy();
    expect(screen.getByText('Example Kitchen')).toBeTruthy();
    expect(screen.getByTestId('link-preview-image').props.source).toEqual({
      uri: 'https://example.com/g.jpg',
    });
    await fireEvent.press(screen.getByRole('button', { name: 'Remove link preview' }));
    expect(onRemove).toHaveBeenCalled();
    expect(smallTouchTargets(view.toJSON())).toEqual([]);
    expect(unlabeledControls(view.toJSON())).toEqual([]);
  });

  test.each(['http://example.com/g.jpg', 'https://localhost/g.jpg', 'javascript:alert(1)'])(
    'shows no image at %s',
    async (imageUrl) => {
      await render(<LinkPreviewCard preview={{ ...preview, imageUrl }} />);
      expect(screen.queryByTestId('link-preview-image')).toBeNull();
      expect(screen.getByText('Gumbo night')).toBeTruthy();
    },
  );

  test('shows no remove button and no image when there is none', async () => {
    await render(<LinkPreviewCard preview={{ ...preview, imageUrl: null }} />);
    expect(screen.queryByRole('button')).toBeNull();
    expect(screen.queryByTestId('link-preview-image')).toBeNull();
    expect(screen.getByText('Gumbo night')).toBeTruthy();
  });
});
