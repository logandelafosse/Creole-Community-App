import { term } from '@kv/localization';
import { Button, Card, Text } from '@kv/ui/native';
import { Image, View } from 'react-native';

import { type LinkPreview, safeImageUrl } from '../index';

export type LinkPreviewCardProps = {
  preview: LinkPreview;
  /** The composer passes this so the author can drop the preview; readers get none. */
  onRemove?: () => void;
};

/** A linked page's image, title and site, as a card under a post or in the composer. */
export function LinkPreviewCard({ preview, onRemove }: LinkPreviewCardProps) {
  // Only an https image on a public-looking host is loaded; anything else is left out.
  const image = safeImageUrl(preview.imageUrl);
  return (
    <Card testID="link-preview">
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
          <Text variant="title" numberOfLines={2}>
            {preview.title}
          </Text>
        ) : null}
        {preview.siteName ? (
          <Text variant="caption" tone="muted" numberOfLines={1}>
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
    </Card>
  );
}
