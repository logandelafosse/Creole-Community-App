import Ionicons from '@expo/vector-icons/Ionicons';
import { useRequestGate } from '@kv/kernel';
import { errorText, shownLabel, t, term, type Shown } from '@kv/localization';
import { ShownText, Term } from '@kv/localization/native';
import { cn, color, softShadow } from '@kv/ui';
import { ariaState, Button, decorative, Text } from '@kv/ui/native';
import { useEffect, useRef, useState, type ComponentProps, type ComponentRef } from 'react';
import { Image, Pressable, useColorScheme, useWindowDimensions, View } from 'react-native';

import { fitInto } from '../screenshots';
import { useScreenshotEdit } from './EditScreenshot';
import { FeedbackLayout, FeedbackTop } from './FeedbackLayout';

export type CheckScreenshotProps = {
  /** The screenshot's file on this device. */
  uri: string;
  /** Done: the screenshot as it now is (a new file once covered or cropped). */
  onDone: (uri: string) => void;
  onRemove: () => void;
  /**
   * A cover or crop was saved: the new file, at once, so the screen keeps it
   * even when the member leaves without Done (by Back or a gesture).
   */
  onEdited?: (uri: string) => void;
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
 * for, Cover a part, Crop and Remove. Covering and cropping need sight and a
 * drag, which their buttons say to a screen reader; Remove and Done work with
 * a screen reader and a keyboard.
 */
export function CheckScreenshot({ uri, onDone, onRemove, onEdited }: CheckScreenshotProps) {
  const scheme = useColorScheme();
  const window = useWindowDimensions();
  // A covered or cropped picture is a new file; the one before is not kept.
  const [current, setCurrent] = useState(uri);
  const size = useImageSize(current);
  // The page's side padding, and room for the note and the actions below.
  const shown = size
    ? fitInto(size, { width: window.width - 32, height: Math.max(240, window.height * 0.5) })
    : null;
  const picture = useRef<ComponentRef<typeof View>>(null);
  const edit = useScreenshotEdit(picture, current, size, shown, (next) => {
    setCurrent(next);
    onEdited?.(next);
  });

  return (
    <FeedbackLayout
      top={
        <FeedbackTop
          title={term('feedback.check.title')}
          action={{
            label: term('feedback.check.done'),
            onPress: () => onDone(current),
            disabled: edit.mode !== null,
          }}
        />
      }
    >
      <View className="items-center">
        <View className="rounded-row border-border dark:border-border-dark bg-muted dark:bg-muted-dark overflow-hidden border">
          {/* The picture as shown, inside the border: the boxes are drawn over it
              and the capture is made at this same size. */}
          <View testID="screenshot-area" style={shown ?? { width: 160, height: 284 }}>
            {/* What a cover captures: the picture and its covers, nothing else. */}
            <View ref={picture} collapsable={false} className="h-full w-full">
              <Image
                source={{ uri: current }}
                resizeMode="contain"
                accessible
                accessibilityRole="image"
                accessibilityLabel={t('feedback.check.image')}
                accessibilityIgnoresInvertColors
                className="h-full w-full"
              />
              {edit.covers}
            </View>
            {edit.overlay}
          </View>
        </View>
      </View>
      {edit.mode ? (
        <Text variant="caption" tone="muted" accessibilityLiveRegion="polite">
          <Term
            k={edit.mode === 'cover' ? 'feedback.check.coverHint' : 'feedback.check.cropHint'}
          />
        </Text>
      ) : null}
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
      {edit.error ? (
        <Text variant="caption" tone="destructive" accessibilityRole="alert">
          {errorText(edit.error)}
        </Text>
      ) : null}
      <View className="flex-row gap-2.5">
        <Tool
          icon="square"
          label={term('feedback.check.cover')}
          a11yLabel={t('feedback.check.coverLabel')}
          tone={edit.mode === 'cover' ? 'on' : 'plain'}
          disabled={!shown || edit.working}
          onPress={() => edit.start('cover')}
        />
        <Tool
          icon="crop-outline"
          label={term('feedback.check.crop')}
          a11yLabel={t('feedback.check.cropLabel')}
          tone={edit.mode === 'crop' ? 'on' : 'plain'}
          disabled={!shown || edit.working}
          onPress={() => edit.start('crop')}
        />
        <Tool
          icon="trash-outline"
          label={term('feedback.check.remove')}
          tone="remove"
          onPress={onRemove}
        />
      </View>
      {edit.mode ? (
        <View className="flex-row gap-2.5">
          <Button
            variant="secondary"
            label={term('feedback.check.cancel')}
            disabled={edit.working}
            onPress={() => edit.start(null)}
            className="flex-1"
          />
          <Button
            label={term(
              edit.mode === 'cover' ? 'feedback.check.coverSave' : 'feedback.check.cropSave',
            )}
            disabled={edit.working || !edit.ready}
            onPress={edit.save}
            className="flex-1"
          />
        </View>
      ) : null}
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
