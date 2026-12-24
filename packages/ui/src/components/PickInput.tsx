import Ionicons from '@expo/vector-icons/Ionicons';
import { shownLabel, type Shown } from '@kv/localization';
import { useEffect, useRef, useState, type ComponentRef } from 'react';
import { Keyboard, Pressable, useWindowDimensions, View } from 'react-native';

import { ariaState, moveFocus } from '../a11y';
import { useColorScheme } from '../colorScheme';
import { color } from '../tokens';
import { Button } from './Button';
import { Chip } from './Chip';
import { Input, type InputProps } from './Input';
import { Sheet } from './Sheet';

// Above this text size two names no longer fit side by side.
const LARGE_TEXT = 1.3;

export type PickInputProps = Omit<InputProps, 'trailing' | 'testID'> & {
  /** The field's test id; the button adds -open and each choice -option-<n>. */
  testID: string;
  /** Every choice, already in the reader's language (such as the months). */
  options: readonly string[];
  /** The chosen option's index, or null. */
  selected: number | null;
  onPick: (index: number) => void;
  /** Names the list and the button that opens it. */
  listTitle: Shown;
  cancelLabel: Shown;
};

/**
 * A field to type in or to fill from a short list, for a choice people know by
 * heart, such as a month. The round button at its end opens the list in a
 * sheet. The caller reads what was typed; the field shows `value` as given.
 */
export function PickInput({
  options,
  selected,
  onPick,
  listTitle,
  cancelLabel,
  ...input
}: PickInputProps) {
  const [open, setOpen] = useState(false);
  const opener = useRef<ComponentRef<typeof Pressable>>(null);
  // The list opens without a dialog trigger, so nothing gives focus back when it
  // closes: a keyboard or screen reader would start again at the top.
  const wasOpen = useRef(false);
  useEffect(() => {
    if (open) {
      wasOpen.current = true;
      return;
    }
    if (!wasOpen.current) return;
    wasOpen.current = false;
    // After the closing sheet has let go of focus.
    const timer = setTimeout(() => moveFocus(opener.current), 50);
    return () => clearTimeout(timer);
  }, [open]);
  const scheme = useColorScheme();
  const { fontScale } = useWindowDimensions();
  return (
    // One box, so the closed sheet's empty root adds no gap in the form around it.
    <View>
      <Input
        {...input}
        trailing={
          <Pressable
            ref={opener}
            testID={`${input.testID}-open`}
            accessibilityRole="button"
            accessibilityLabel={shownLabel(listTitle)}
            {...ariaState({ expanded: open })}
            onPress={() => {
              Keyboard.dismiss();
              setOpen(true);
            }}
            className="min-h-11 min-w-11 items-center justify-center rounded-full active:bg-muted dark:active:bg-muted-dark"
          >
            <Ionicons name="chevron-down" size={22} color={color('foreground', scheme)} />
          </Pressable>
        }
      />
      <Sheet open={open} onOpenChange={setOpen} title={listTitle} scrolls>
        <View
          accessibilityRole="radiogroup"
          accessibilityLabel={shownLabel(listTitle)}
          className="flex-row flex-wrap justify-between gap-y-2"
        >
          {options.map((option, index) => (
            <Chip
              key={option}
              testID={`${input.testID}-option-${index + 1}`}
              role="radio"
              label={option}
              selected={index === selected}
              className={fontScale > LARGE_TEXT ? 'w-full' : 'w-[49%]'}
              onPress={() => {
                setOpen(false);
                onPick(index);
              }}
            />
          ))}
        </View>
        <Button variant="ghost" label={cancelLabel} onPress={() => setOpen(false)} />
      </Sheet>
    </View>
  );
}
