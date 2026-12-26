import type { Shown } from '@kv/localization';
import { ShownText } from '@kv/localization/native';
import { useState } from 'react';
import { Image, View } from 'react-native';

import { cn } from '../cn';
import { Button } from './Button';
import { Text } from './Text';

export type CoveredPhotoProps = {
  /** The photo's link, or null while there is none. It isn't loaded before it is shown. */
  uri: string | null;
  /** Width over height, or null while it isn't known. */
  shape?: number | null;
  /** What the photo is, for screen readers. */
  label: string;
  /** The button that shows it. */
  showLabel: Shown;
  /** Said in its place when it can't be shown. */
  missing: Shown;
};

const FRAME = 'w-full max-w-xl rounded-row';
const EMPTY =
  'items-center justify-center border-2 border-dashed border-border p-4 dark:border-border-dark';
/** What most phone photos have on their side. */
const UNKNOWN = 4 / 3;

/** A photo that stays covered until the person asks for it, then shows whole. */
export function CoveredPhoto({ uri, shape, label, showLabel, missing }: CoveredPhotoProps) {
  const [shown, setShown] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  if (!shown) {
    return (
      <View className={cn(FRAME, EMPTY)}>
        <Button variant="secondary" label={showLabel} onPress={() => setShown(true)} />
      </View>
    );
  }
  if (!uri || uri === failed) {
    return (
      <View className={cn(FRAME, EMPTY)} accessibilityLiveRegion="polite">
        <Text tone="muted">
          <ShownText value={missing} />
        </Text>
      </View>
    );
  }
  return (
    <Image
      source={{ uri }}
      onError={() => setFailed(uri)}
      style={{ aspectRatio: shape ?? UNKNOWN }}
      className={cn(FRAME, 'bg-muted dark:bg-muted-dark')}
      accessible
      accessibilityRole="image"
      accessibilityLabel={label}
      accessibilityIgnoresInvertColors
    />
  );
}
