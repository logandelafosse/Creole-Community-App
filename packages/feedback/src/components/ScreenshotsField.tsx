import Ionicons from '@expo/vector-icons/Ionicons';
import { useRequestGate, type Result } from '@kv/kernel';
import { errorText, t } from '@kv/localization';
import { Term } from '@kv/localization/native';
import { color } from '@kv/ui';
import { decorative, Text, useColorScheme } from '@kv/ui/native';
import { useState } from 'react';
import { Image, Pressable, View } from 'react-native';

import type { Screenshot } from '../item';

export type ScreenshotsFieldProps = {
  list: Screenshot[];
  /** feedback.max_screenshots: Add is gone once there are this many. */
  max: number;
  /** Opens the system photo picker: a local address, or null when it was closed. */
  pick: () => Promise<Result<string | null>>;
  onChange: (list: Screenshot[]) => void;
  /** A tap on a thumbnail: check it, cover a part, crop or remove it. */
  onOpen: (index: number) => void;
};

/** "Screenshots" on the write screens (US-FB-04): thumbnails and Add, up to the most. */
export function ScreenshotsField({ list, max, pick, onChange, onOpen }: ScreenshotsFieldProps) {
  const scheme = useColorScheme();
  const gate = useRequestGate();
  const [picking, setPicking] = useState(false);
  const [error, setError] = useState<string | null>(null);

  function add() {
    if (picking) return;
    setPicking(true);
    // The picker covers the form, so the list can't change while it is open.
    void gate
      .latest('pick', pick, (picked) => {
        setPicking(false);
        setError(picked.ok ? null : picked.code);
        if (picked.ok && picked.value && list.length < max)
          onChange([...list, { uri: picked.value }]);
      })
      .catch(() => {
        setPicking(false);
        setError('unreadable_image');
      });
  }

  return (
    <View className="gap-2">
      <Text variant="label">
        <Term k="feedback.screenshots.title" />{' '}
        <Text variant="body" tone="muted" className="text-label">
          <Term k="feedback.optional" />
        </Text>
      </Text>
      <View className="flex-row flex-wrap gap-3">
        {list.map((shot, i) => (
          <Pressable
            key={`${i}-${shot.uri ?? shot.mediaId}`}
            accessibilityRole="button"
            accessibilityLabel={t('feedback.screenshots.open', { n: i + 1 })}
            onPress={() => onOpen(i)}
            className="rounded-row border-border dark:border-border-dark bg-muted dark:bg-muted-dark h-32 min-h-32 w-20 min-w-20 overflow-hidden border active:scale-[0.97]"
          >
            {shot.uri ? (
              <Image
                source={{ uri: shot.uri }}
                resizeMode="cover"
                accessibilityIgnoresInvertColors
                className="h-full w-full"
                {...decorative}
              />
            ) : null}
          </Pressable>
        ))}
        {list.length < max ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={t('feedback.screenshots.addLabel')}
            disabled={picking}
            onPress={add}
            className="rounded-row border-border dark:border-border-dark min-h-32 w-20 min-w-20 items-center justify-center gap-1 border-[1.5px] border-dashed active:scale-[0.97]"
          >
            <Ionicons name="add" size={22} color={color('foreground', scheme)} {...decorative} />
            <Text variant="caption">
              <Term k="feedback.screenshots.add" />
            </Text>
          </Pressable>
        ) : null}
      </View>
      {error ? (
        <Text variant="caption" tone="destructive" accessibilityRole="alert">
          {errorText(error)}
        </Text>
      ) : null}
      <Text variant="caption" tone="muted">
        <Term k={list.length > 0 ? 'feedback.screenshots.some' : 'feedback.screenshots.none'} />
      </Text>
    </View>
  );
}
