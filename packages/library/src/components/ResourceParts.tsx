// Parts the resource list and the resource screen share.
import Ionicons from '@expo/vector-icons/Ionicons';
import { openExternal } from '@kv/kernel/native';
import { shownLabel, term } from '@kv/localization';
import { color } from '@kv/ui';
import { decorative, useColorScheme } from '@kv/ui/native';
import { useCallback, useState, type ComponentProps } from 'react';
import { Image, Pressable, View } from 'react-native';

import {
  resourceFormat,
  type LibraryLanguage,
  type Resource,
  type ResourceFormat,
  type ResourceType,
} from '../index';

/** A type's label; the server stores codes only. */
export const typeLabel = (type: ResourceType) => term(`screens.library.types.${type}`);

/** A language's label; the server stores codes only. */
export const languageLabel = (language: LibraryLanguage) =>
  term(`screens.library.languages.${language}`);

/** What a resource is, in one word; its icon says the same. */
export const formatLabel = (format: ResourceFormat) => term(`screens.library.formats.${format}`);

const ICONS: Record<ResourceFormat, ComponentProps<typeof Ionicons>['name']> = {
  book: 'book',
  document: 'document-text',
  video: 'videocam',
  audio: 'headset',
  music: 'musical-notes',
  website: 'globe-outline',
};

type FormatIconProps = { resource: Resource; size: number; onTile?: boolean };

/** Purple on the lavender tile, ink on a picture's card-coloured circle. */
function FormatIcon({ resource, size, onTile }: FormatIconProps) {
  const scheme = useColorScheme();
  const format = resourceFormat(resource);
  return (
    <Ionicons
      testID={`resource-icon-${resource.id}-${format}`}
      name={ICONS[format]}
      size={size}
      color={color(onTile ? 'primary' : 'foreground', scheme)}
    />
  );
}

/** Over the picture of a video or podcast that plays in the app; the whole picture is the button. */
function PlayMark() {
  const scheme = useColorScheme();
  return (
    <View className="absolute inset-0 items-center justify-center">
      <View className="bg-primary dark:bg-primary-dark h-16 w-16 items-center justify-center rounded-full pl-1">
        <Ionicons name="play" size={32} color={color('primary-foreground', scheme)} />
      </View>
    </View>
  );
}

type ResourceImageProps = {
  resource: Resource;
  wide?: boolean;
  /** Makes the picture a play button. */
  onPlay?: () => void;
  /** That button plays a podcast, and says so to a screen reader. */
  podcast?: boolean;
};

/**
 * The resource's picture with a small icon of its format in the corner, or,
 * with no picture or one that doesn't load, a lavender tile with a large one.
 */
export function ResourceImage({ resource, wide, onPlay, podcast }: ResourceImageProps) {
  // The picture that failed, so that another resource's picture gets its own try.
  const [failed, setFailed] = useState<string | null>(null);
  const picture = resource.imageUrl !== failed ? resource.imageUrl : null;
  const box = `rounded-row bg-muted dark:bg-muted-dark ${wide ? 'aspect-video w-full' : 'h-16 w-16'}`;
  // A row says its format in its own label; the detail's picture says it here.
  const a11y = wide
    ? ({
        accessible: true,
        accessibilityRole: 'image',
        accessibilityLabel: shownLabel(formatLabel(resourceFormat(resource))),
      } as const)
    : decorative;
  if (onPlay) {
    return (
      <Pressable
        testID="resource-play"
        accessibilityRole="button"
        accessibilityLabel={shownLabel(
          term(podcast ? 'screens.library.playPodcast' : 'screens.library.play'),
        )}
        onPress={onPlay}
        className="min-h-touch w-full active:opacity-80"
      >
        {picture ? (
          <Image
            testID={`resource-image-${resource.id}`}
            source={{ uri: picture }}
            onError={() => setFailed(picture)}
            className={box}
            accessibilityIgnoresInvertColors
          />
        ) : (
          <View testID={`resource-image-${resource.id}-placeholder`} className={box} />
        )}
        <PlayMark />
      </Pressable>
    );
  }
  return picture ? (
    <View className={wide ? 'w-full' : 'h-16 w-16'} {...a11y}>
      <Image
        testID={`resource-image-${resource.id}`}
        source={{ uri: picture }}
        onError={() => setFailed(picture)}
        className={box}
        accessibilityIgnoresInvertColors
      />
      <View
        className={`bg-card dark:bg-card-dark absolute items-center justify-center rounded-full ${
          wide ? 'bottom-3 left-3 h-11 w-11' : 'bottom-1 left-1 h-6 w-6'
        }`}
      >
        <FormatIcon resource={resource} size={wide ? 24 : 14} />
      </View>
    </View>
  ) : (
    <View
      testID={`resource-image-${resource.id}-placeholder`}
      className={`items-center justify-center ${box}`}
      {...a11y}
    >
      <FormatIcon resource={resource} size={wide ? 64 : 30} onTile />
    </View>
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
