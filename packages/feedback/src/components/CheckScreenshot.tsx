import Ionicons from '@expo/vector-icons/Ionicons';
import { useRequestGate } from '@kv/kernel';
import { shownLabel, t, term, type Shown } from '@kv/localization';
import { ShownText, Term } from '@kv/localization/native';
import { cn, color, softShadow } from '@kv/ui';
import { ariaState, decorative, Text } from '@kv/ui/native';
import { useEffect, useState, type ComponentProps } from 'react';
import { Image, Pressable, useColorScheme, useWindowDimensions, View } from 'react-native';

import { fitInto } from '../screenshots';
import { FeedbackLayout, FeedbackTop } from './FeedbackLayout';

export type CheckScreenshotProps = {
  /** The screenshot's file on this device. */
  uri: string;
  /** Done: the screenshot as it now is (a new file once covered or cropped). */
  onDone: (uri: string) => void;
  onRemove: () => void;
};

type Size = { width: number; height: number };

/** The picture's size; null until read, or when it can't be read. */
function useImageSize(uri: string): Size | null {
  const gate = useRequestGate();
  const [size, setSize] = useState<{ uri: string; size: Size } | null>(null);
  useEffect(() => {
    void gate.latest(
      'size',
      () =>
        new Promise<Size | null>((resolve) =>
          Image.getSize(
            uri,
            (width, height) => resolve({ width, height }),
            () => resolve(null),
          ),
        ),
      (read) => setSize(read ? { uri, size: read } : null),
    );
  }, [gate, uri]);
  return size?.uri === uri ? size.size : null;
}

/**
 * "Check your screenshot" (US-FB-04): the picture full size, what to look
 * for, and Remove. Remove and Done work with a screen reader and a keyboard.
 */
export function CheckScreenshot({ uri, onDone, onRemove }: CheckScreenshotProps) {
  const scheme = useColorScheme();
  const window = useWindowDimensions();
  const size = useImageSize(uri);
  // The page's side padding, and room for the note and the actions below.
  const shown = size
    ? fitInto(size, { width: window.width - 32, height: Math.max(240, window.height * 0.5) })
    : null;

  return (
    <FeedbackLayout
      top={
        <FeedbackTop
          title={term('feedback.check.title')}
          action={{ label: term('feedback.check.done'), onPress: () => onDone(uri) }}
        />
      }
    >
      <View className="items-center">
        <View
          className="rounded-row border-border dark:border-border-dark bg-muted dark:bg-muted-dark overflow-hidden border"
          style={shown ?? { width: 160, height: 284 }}
        >
          <Image
            source={{ uri }}
            resizeMode="contain"
            accessible
            accessibilityRole="image"
            accessibilityLabel={t('feedback.check.image')}
            accessibilityIgnoresInvertColors
            className="h-full w-full"
          />
        </View>
      </View>
      <View className="rounded-row bg-accent-soft dark:bg-accent-soft-dark flex-row gap-3 p-4">
        <Ionicons
          name="eye-outline"
          size={22}
          color={color('foreground', scheme)}
          {...decorative}
        />
        <View className="flex-1 gap-1">
          <Text variant="label">
            <Term k="feedback.check.privateTitle" />
          </Text>
          <Text variant="caption">
            <Term k="feedback.check.privateBody" />
          </Text>
        </View>
      </View>
      <View className="flex-row gap-2.5">
        <Tool
          icon="trash-outline"
          label={term('feedback.check.remove')}
          tone="remove"
          onPress={onRemove}
        />
      </View>
    </FeedbackLayout>
  );
}

type Tone = 'plain' | 'on' | 'remove';
// Each kind of action's tile, text and icon colour (design: card, selected, destructive).
const TILE = {
  plain: 'bg-card dark:bg-card-dark',
  on: 'bg-selected dark:bg-selected-dark',
  remove: 'bg-destructive-soft dark:bg-destructive-soft-dark',
};
const TEXT = {
  plain: 'text-foreground dark:text-foreground-dark',
  on: 'text-selected-foreground dark:text-selected-foreground-dark',
  remove: 'text-destructive dark:text-destructive-dark',
};
const INK = { plain: 'foreground', on: 'selected-foreground', remove: 'destructive' };

/** One of the actions under the picture: an icon over its name. */
function Tool(props: {
  icon: ComponentProps<typeof Ionicons>['name'];
  label: Shown;
  /** A longer name for screen readers, beginning with the shown one. */
  a11yLabel?: string;
  tone?: Tone;
  disabled?: boolean;
  onPress: () => void;
}) {
  const scheme = useColorScheme();
  const tone = props.tone ?? 'plain';
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={props.a11yLabel ?? shownLabel(props.label)}
      {...ariaState({ disabled: !!props.disabled })}
      disabled={props.disabled}
      onPress={props.onPress}
      className={cn(
        'rounded-row min-h-16 flex-1 items-center justify-center gap-1 p-2 active:scale-[0.97]',
        TILE[tone],
        props.disabled && 'opacity-50',
      )}
      style={tone === 'plain' ? softShadow : undefined}
    >
      <Ionicons name={props.icon} size={22} color={color(INK[tone], scheme)} {...decorative} />
      <Text
        variant="caption"
        tone="inherit"
        className={cn('font-body-bold text-center', TEXT[tone])}
      >
        <ShownText value={props.label} />
      </Text>
    </Pressable>
  );
}
