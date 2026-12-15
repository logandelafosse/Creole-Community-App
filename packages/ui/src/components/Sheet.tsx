import * as DialogPrimitive from '@rn-primitives/dialog';
import type { ReactNode } from 'react';
import { View } from 'react-native';

import { cn } from '../cn';
import { Text } from './Text';

export type SheetProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Heading, already translated. Also names the sheet for screen readers. */
  title: string;
  description?: string;
  children?: ReactNode;
  className?: string;
};

// A panel that slides up from the bottom. Put a Button with a close label in
// children; tapping outside also closes it.
export function Sheet({ open, onOpenChange, title, description, children, className }: SheetProps) {
  return (
    <DialogPrimitive.Root open={open} onOpenChange={onOpenChange}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className="absolute inset-0 justify-end bg-black/50">
          <DialogPrimitive.Content
            accessibilityViewIsModal
            className={cn(
              'gap-3 rounded-t-2xl bg-background p-6 pb-10 dark:bg-background-dark',
              className,
            )}
          >
            <DialogPrimitive.Title asChild>
              <Text variant="title" accessibilityRole="header">
                {title}
              </Text>
            </DialogPrimitive.Title>
            {description ? (
              <DialogPrimitive.Description asChild>
                <Text tone="muted">{description}</Text>
              </DialogPrimitive.Description>
            ) : null}
            <View className="gap-3">{children}</View>
          </DialogPrimitive.Content>
        </DialogPrimitive.Overlay>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}
