import { shownLabel, type Shown } from '@kv/localization';
import { ShownText } from '@kv/localization/native';
import * as TabsPrimitive from '@rn-primitives/tabs';
import type { ReactNode } from 'react';

import { cn } from '../cn';
import { Text } from './Text';

export type TabItem = { value: string; label: Shown };

export type TabsProps = {
  value: string;
  onValueChange: (value: string) => void;
  tabs: TabItem[];
  children: ReactNode;
  className?: string;
};

export function Tabs({ value, onValueChange, tabs, children, className }: TabsProps) {
  return (
    <TabsPrimitive.Root
      value={value}
      onValueChange={onValueChange}
      className={cn('gap-3', className)}
    >
      <TabsPrimitive.List className="flex-row gap-1 rounded-full bg-muted p-1 dark:bg-muted-dark">
        {tabs.map((tab) => {
          const selected = tab.value === value;
          return (
            <TabsPrimitive.Trigger
              key={tab.value}
              value={tab.value}
              accessibilityRole="tab"
              accessibilityLabel={shownLabel(tab.label)}
              accessibilityState={{ selected }}
              className={cn(
                'min-h-11 min-w-11 flex-1 items-center justify-center rounded-full border px-3 py-2',
                // The white pill is under 3:1 on the track, so it also has an edge (#165).
                selected
                  ? 'border-foreground bg-card dark:border-foreground-dark dark:bg-card-dark'
                  : 'border-transparent',
              )}
            >
              <Text variant="label" tone={selected ? 'default' : 'muted'}>
                <ShownText value={tab.label} />
              </Text>
            </TabsPrimitive.Trigger>
          );
        })}
      </TabsPrimitive.List>
      {children}
    </TabsPrimitive.Root>
  );
}

export const TabsContent = TabsPrimitive.Content;
