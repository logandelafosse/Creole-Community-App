import type { Shown } from '@kv/localization';
import { ShownText } from '@kv/localization/native';
import { useState } from 'react';
import { ActivityIndicator, Image, View } from 'react-native';

import { cn } from '../cn';
import { Button } from './Button';
import { Text } from './Text';

export type CoveredPhotoProps = {
  /** The photo's link, or null while there is none. It isn't loaded before it is shown. */
  uri: string | null;
  /** Width over height, or null while it isn't known. */
  shape?: number | null;
  /** Why there is no link: still being asked for, the request failed, or no such photo. */
  wait: 'loading' | 'failed' | 'gone';
  /** What the photo is, for screen readers. */
  label: string;
  /** The button that shows it. */
  showLabel: Shown;
  /** What the spinner is, for screen readers. */
  loading: string;
  /** Said in its place when the photo is gone. */
  missing: Shown;
  /** Said in its place when the link or the photo didn't load, with a button to try again. */
  failed: Shown;
  retryLabel: Shown;
  onRetry: () => void;
};

const FRAME = 'w-full max-w-xl rounded-row';
const EMPTY =
  'items-center justify-center border-2 border-dashed border-border p-4 dark:border-border-dark';
/** What most phone photos have on their side. */
const UNKNOWN = 4 / 3;

/** A photo that stays covered until the person asks for it, then shows whole. */
export function CoveredPhoto({
  uri,
  shape,
  wait,
  label,
  showLabel,
  loading,
  missing,
  failed,
  retryLabel,
  onRetry,
}: CoveredPhotoProps) {
  const [shown, setShown] = useState(false);
  // The link that didn't load; a newer one is tried by itself.
  const [broken, setBroken] = useState<string | null>(null);
  if (!shown) {
    return (
      <View className={cn(FRAME, EMPTY)}>
        <Button variant="secondary" label={showLabel} onPress={() => setShown(true)} />
      </View>
    );
  }
  if (!uri || uri === broken) {
    const why = uri ? 'failed' : wait;
    return (
      <View className={cn(FRAME, EMPTY, 'gap-3')} accessibilityLiveRegion="polite">
        {why === 'loading' ? (
          <ActivityIndicator accessibilityLabel={loading} />
        ) : (
          <Text tone="muted">
            <ShownText value={why === 'gone' ? missing : failed} />
          </Text>
        )}
        {why === 'failed' ? (
          <Button
            variant="secondary"
            label={retryLabel}
            onPress={() => {
              setBroken(null);
              onRetry();
            }}
          />
        ) : null}
      </View>
    );
  }
  return (
    <Image
      source={{ uri }}
      onError={() => setBroken(uri)}
      style={{ aspectRatio: shape ?? UNKNOWN }}
      className={cn(FRAME, 'bg-muted dark:bg-muted-dark')}
      accessible
      accessibilityRole="image"
      accessibilityLabel={label}
      accessibilityIgnoresInvertColors
    />
  );
}
