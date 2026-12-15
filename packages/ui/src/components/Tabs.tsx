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
      <TabsPrimitive.List className="flex-row rounded-lg bg-muted p-1 dark:bg-muted-dark">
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
                'min-h-11 min-w-11 flex-1 items-center justify-center rounded-md px-3 py-2',
                selected && 'bg-background dark:bg-background-dark',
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
