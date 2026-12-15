import { View, type ViewProps } from 'react-native';

import { cn } from '../cn';

export type CardProps = ViewProps & { className?: string };

export function Card({ className, ...props }: CardProps) {
  return (
    <View
      className={cn(
        'gap-2 rounded-xl border border-border bg-card p-4 dark:border-border-dark dark:bg-card-dark',
        className,
      )}
      {...props}
    />
  );
}
