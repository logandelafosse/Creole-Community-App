import { View, type ViewProps } from 'react-native';

import { cn } from '../cn';
import { softShadow } from '../tokens';

export type CardProps = ViewProps & { className?: string };

// White, rounded, a soft shadow and no border (docs/design/README.md).
export function Card({ className, style, ...props }: CardProps) {
  return (
    <View
      className={cn('gap-3 rounded-card bg-card p-4 dark:bg-card-dark', className)}
      style={[softShadow, style]}
      {...props}
    />
  );
}
