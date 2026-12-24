import { term } from '@kv/localization';
import { Button, Card, Text } from '@kv/ui/native';
import { Image, View, type ViewProps } from 'react-native';

import { type LinkPreview, safeImageUrl } from '../index';

export type LinkPreviewCardProps = {
  preview: LinkPreview;
  /** The composer passes this so the author can drop the preview; readers get none. */
  onRemove?: () => void;
  /** Inside another card: no shadow, on sand, as the design has for items in a card. */
  inset?: boolean;
  /** On the post's own screen: the title is not cut. */
  whole?: boolean;
};

/** A linked page's image, title and site, as a card under a post or in the composer. */
export function LinkPreviewCard({ preview, onRemove, inset, whole }: LinkPreviewCardProps) {
  // Only an https image on a public-looking host is loaded; anything else is left out.
  const image = safeImageUrl(preview.imageUrl);
  const Frame = inset ? Inset : Card;
  return (
    <Frame testID="link-preview">
      {image ? (
        <Image
          testID="link-preview-image"
          source={{ uri: image }}
          className="rounded-row bg-muted dark:bg-muted-dark aspect-video w-full"
          accessibilityIgnoresInvertColors
          accessible={false}
        />
      ) : null}
      <View className="gap-1">
        {preview.title ? (
          <Text
            variant="title"
            // a11y-allow-line-cut: the page title, up to 300 characters; the post's own screen shows it whole, and in the composer the author's full link is in the field above it
            numberOfLines={whole ? undefined : 2}
          >
            {preview.title}
          </Text>
        ) : null}
        {preview.siteName ? (
          <Text
            variant="caption"
            tone="muted"
            // a11y-allow-line-cut: the site's host name, one line; a post's label reads it whole
            numberOfLines={1}
          >
            {preview.siteName}
          </Text>
        ) : null}
      </View>
      {onRemove ? (
        <Button
          variant="ghost"
          label={term('content.removePreview')}
          onPress={onRemove}
          className="self-start"
        />
      ) : null}
    </Frame>
  );
}

function Inset(props: ViewProps) {
  return <View className="rounded-row bg-muted dark:bg-muted-dark gap-3 p-4" {...props} />;
}
