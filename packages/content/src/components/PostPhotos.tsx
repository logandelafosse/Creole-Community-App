// A post's photos. Opened, a post shows each photo whole. In a list one photo keeps its
// shape too, within limits, and several share a grid of squares so the post stays short.
import { Image, View } from 'react-native';

type Props = {
  ids: readonly string[];
  /** The link for a photo, or null while it is not known (a dashed frame shows). */
  uriOf?: (mediaId: string) => string | null;
  /** A photo's width over its height, or null while it is not known. */
  shapeOf?: (mediaId: string) => number | null;
  /** On the post's own screen: every photo whole, one under another. */
  whole: boolean;
};

/** Used until a photo's shape is known: what most phone photos have on their side. */
const UNKNOWN = 4 / 3;
/** In a list: no taller than a phone photo held upright, and no flatter than a panorama. */
const TALLEST = 3 / 4;
const WIDEST = 3;

const FRAME = 'rounded-row bg-muted dark:bg-muted-dark';

/** Width over height of the frame for photo `i` of `count`. */
export function frameShape(shape: number | null, i: number, count: number, whole: boolean): number {
  if (whole) return shape ?? UNKNOWN;
  if (count === 1) return Math.min(WIDEST, Math.max(TALLEST, shape ?? UNKNOWN));
  // An odd one out leads the grid across both columns.
  return count % 2 === 1 && i === 0 ? 2 : 1;
}

export function PostPhotos({ ids, uriOf, shapeOf, whole }: Props) {
  if (ids.length === 0) return null;
  const grid = !whole && ids.length > 1;
  return (
    // The width limit keeps a tall photo on screen in a wide browser window. `items-start`:
    // without it iOS and Android stretch the grid's frames to a height of 0.
    <View
      className={`w-full max-w-xl self-center ${grid ? 'flex-row flex-wrap items-start justify-between gap-y-2' : 'gap-3'}`}
    >
      {ids.map((id, i) => {
        const uri = uriOf?.(id) ?? null;
        const style = {
          aspectRatio: frameShape(shapeOf?.(id) ?? null, i, ids.length, whole),
          width: grid && !(ids.length % 2 === 1 && i === 0) ? '49%' : '100%',
        } as const;
        // Keyed by link, so a recycled row never shows the last post's photo.
        return uri ? (
          <Image
            key={uri}
            testID={`feed-item-photo-${id}`}
            source={{ uri }}
            style={style}
            className={FRAME}
            accessibilityIgnoresInvertColors
          />
        ) : (
          <View
            key={`${id}-placeholder`}
            testID={`feed-item-photo-${id}-placeholder`}
            style={style}
            className={`${FRAME} border-border dark:border-border-dark border-2 border-dashed`}
          />
        );
      })}
    </View>
  );
}
