import { useState } from 'react';
import { Image, View } from 'react-native';

import { cn } from '../cn';
import { Text } from './Text';

export type AvatarProps = {
  /** The person's or group's display name. Used as the accessible name and for initials. */
  name: string;
  uri?: string;
  size?: 'sm' | 'md' | 'lg' | 'xl';
  className?: string;
};

const sizes = { sm: 'h-8 w-8', md: 'h-12 w-12', lg: 'h-16 w-16', xl: 'h-28 w-28' } as const;

export function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  const letters = parts.length > 1 ? [parts[0] ?? '', parts[parts.length - 1] ?? ''] : parts;
  return letters.map((p) => Array.from(p)[0]?.toUpperCase() ?? '').join('');
}

// One accessible image named after the person. The initials are decorative:
// screen readers read the name instead.
export function Avatar({ name, uri, size = 'md', className }: AvatarProps) {
  // The address that failed, so a new photo in the same place is tried.
  const [failed, setFailed] = useState<string | null>(null);
  return (
    <View
      accessible
      accessibilityRole="image"
      accessibilityLabel={name}
      className={cn(
        'items-center justify-center overflow-hidden rounded-full bg-muted dark:bg-muted-dark',
        sizes[size],
        className,
      )}
    >
      {uri && uri !== failed ? (
        <Image
          source={{ uri }}
          onError={() => setFailed(uri)}
          className="h-full w-full"
          accessibilityIgnoresInvertColors
        />
      ) : (
        <Text
          variant="label"
          tone="muted"
          importantForAccessibility="no-hide-descendants"
          accessibilityElementsHidden
        >
          {initials(name)}
        </Text>
      )}
    </View>
  );
}
