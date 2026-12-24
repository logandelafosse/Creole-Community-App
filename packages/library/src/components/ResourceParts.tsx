// Parts the resource list and the resource screen share.
import { openExternal } from '@kv/kernel/native';
import { t, term } from '@kv/localization';
import { useCallback, useState } from 'react';
import { Image, View } from 'react-native';

import type { LibraryLanguage, Resource, ResourceType } from '../index';

/** A type's label; the server stores codes only. */
export const typeLabel = (type: ResourceType) => term(`screens.library.types.${type}`);

/** A language's label; the server stores codes only. */
export const languageLabel = (language: LibraryLanguage) =>
  term(`screens.library.languages.${language}`);

/** The resource's picture, or the design's sand placeholder, labeled as no picture. */
export function ResourceImage({ resource, wide }: { resource: Resource; wide?: boolean }) {
  const frame = wide ? 'aspect-video w-full' : 'h-16 w-16';
  return resource.imageUrl ? (
    <Image
      testID={`resource-image-${resource.id}`}
      source={{ uri: resource.imageUrl }}
      className={`rounded-row bg-muted dark:bg-muted-dark ${frame}`}
      accessibilityIgnoresInvertColors
    />
  ) : (
    <View
      testID={`resource-image-${resource.id}-placeholder`}
      accessible={wide}
      accessibilityRole={wide ? 'image' : undefined}
      accessibilityLabel={wide ? t('screens.library.noImage') : undefined}
      className={`rounded-row border-border bg-muted dark:border-border-dark dark:bg-muted-dark border-2 border-dashed ${frame}`}
    />
  );
}

/** Opens a link in the phone's own browser (never inside the app); keeps why it failed. */
export function useOpenLink() {
  const [error, setError] = useState<string | null>(null);
  const open = useCallback(async (url: string) => {
    setError(null);
    const res = await openExternal(url);
    if (!res.ok) setError(res.code);
  }, []);
  return { open, error };
}
