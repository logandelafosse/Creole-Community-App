import { shownLabel, type Shown } from '@kv/localization';
import { ShownText } from '@kv/localization/native';
import * as DialogPrimitive from '@rn-primitives/dialog';
import type { ReactNode } from 'react';
import { View } from 'react-native';

import { cn } from '../cn';
import { Text } from './Text';

export type SheetProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Heading: term('key') or text made from data. Also names the sheet for screen readers. */
  title: Shown;
  description?: Shown;
  children?: ReactNode;
  className?: string;
};

// A panel that slides up from the bottom. Put a Button with a close label in
// children; tapping outside also closes it.
export function Sheet({ open, onOpenChange, title, description, children, className }: SheetProps) {
  return (
    <DialogPrimitive.Root open={open} onOpenChange={onOpenChange}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className="absolute inset-0 justify-end bg-selected/50">
          <DialogPrimitive.Content
            accessibilityViewIsModal
            className={cn(
              'gap-3 rounded-t-sheet bg-card px-4 pb-10 pt-2.5 dark:bg-card-dark',
              className,
            )}
          >
            <View
              importantForAccessibility="no-hide-descendants"
              accessibilityElementsHidden
              className="mb-1.5 h-1.5 w-11 self-center rounded-full bg-muted dark:bg-muted-dark"
            />
            <DialogPrimitive.Title asChild>
              <Text
                variant="title"
                accessibilityRole="header"
                accessibilityLabel={shownLabel(title)}
              >
                <ShownText value={title} />
              </Text>
            </DialogPrimitive.Title>
            {description ? (
              <DialogPrimitive.Description asChild>
                <Text tone="muted" accessibilityLabel={shownLabel(description)}>
                  <ShownText value={description} />
                </Text>
              </DialogPrimitive.Description>
            ) : null}
            <View className="gap-3">{children}</View>
          </DialogPrimitive.Content>
        </DialogPrimitive.Overlay>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}
