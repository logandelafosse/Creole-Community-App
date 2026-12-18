// The composer's picked photos, each in a rounded frame with its upload state
// and a Remove button.
import { MAX_POST_PHOTOS } from '@kv/content';
import { errorText, t, term } from '@kv/localization';
import { Button, Text } from '@kv/ui/native';
import { Image, View } from 'react-native';

import type { Photo } from './usePhotos';

type Props = { photos: Photo[]; busy: boolean; onRemove: (key: number) => void };

export function PhotoStrip({ photos, busy, onRemove }: Props) {
  if (photos.length === 0) return null;
  return (
    <View className="gap-2">
      <Text tone="muted">
        {t('screens.compose.photoCount', { count: photos.length, max: MAX_POST_PHOTOS })}
      </Text>
      <View className="flex-row flex-wrap gap-3">
        {photos.map((p, i) => (
          <View key={p.key} className="w-40 gap-1">
            <Image
              source={{ uri: p.uri }}
              accessible
              accessibilityLabel={t('screens.compose.photo', { n: i + 1 })}
              accessibilityIgnoresInvertColors
              className="aspect-square w-full rounded-row bg-muted dark:bg-muted-dark"
            />
            {p.status === 'uploading' ? (
              <Text variant="caption" tone="muted" accessibilityLiveRegion="polite">
                {t('screens.compose.uploading')}
              </Text>
            ) : null}
            {p.status === 'failed' && p.error ? (
              <Text variant="caption" tone="destructive">
                {errorText(p.error)}
              </Text>
            ) : null}
            <Button
              variant="ghost"
              label={term('screens.compose.remove')}
              accessibilityLabel={t('screens.compose.removePhoto', { n: i + 1 })}
              disabled={busy}
              onPress={() => onRemove(p.key)}
              className="self-start"
            />
          </View>
        ))}
      </View>
    </View>
  );
}
