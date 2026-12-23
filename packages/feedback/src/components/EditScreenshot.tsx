// Cover a part and Crop on "Check your screenshot" (US-FB-04, FB2 spike). A
// drag over the picture draws a box (core PanResponder, which works on the web
// too). Saving makes a new file; the one before is not used again.
import { useRequestGate } from '@kv/kernel';
import { cropPhoto } from '@kv/media/native';
import { color } from '@kv/ui';
import { decorative } from '@kv/ui/native';
import { useMemo, useRef, useState, type ComponentRef, type RefObject } from 'react';
import {
  PanResponder,
  View,
  type GestureResponderEvent,
  type PanResponderGestureState,
} from 'react-native';

import { dragBox, inPixels, type Box } from '../screenshots';
import { coverPicture } from './cover';

type Size = { width: number; height: number };
export type EditMode = 'cover' | 'crop' | null;

/** Where a box sits over the picture as shown. */
const place = (box: Box, shown: Size) => ({
  left: box.x * shown.width,
  top: box.y * shown.height,
  width: box.width * shown.width,
  height: box.height * shown.height,
});

/**
 * The editing state for one picture: the boxes drawn (covers, or the one
 * crop), and the parts to render over the picture. `picture` is the View
 * that holds only the picture and its covers: a phone captures it.
 */
export function useScreenshotEdit(
  picture: RefObject<ComponentRef<typeof View> | null>,
  uri: string,
  size: Size | null,
  shown: Size | null,
  onEdited: (uri: string) => void,
) {
  const gate = useRequestGate();
  const [mode, setMode] = useState<EditMode>(null);
  const [boxes, setBoxes] = useState<Box[]>([]);
  const [drawing, setDrawing] = useState<Box | null>(null);
  const [working, setWorking] = useState(false);
  // Two presses before the screen draws again would both see working false.
  const busy = useRef(false);
  const [error, setError] = useState<string | null>(null);
  // One responder for as long as the picture's shown size and the mode stay:
  // a new one would lose the drag in progress.
  const [width, height] = [shown?.width ?? 0, shown?.height ?? 0];
  const handlers = useMemo(() => {
    // Where a drag started is where the finger is less how far it moved.
    const box = (e: GestureResponderEvent, g: PanResponderGestureState, min?: number) => {
      const to = { x: e.nativeEvent.locationX, y: e.nativeEvent.locationY };
      return dragBox({ x: to.x - g.dx, y: to.y - g.dy }, to, { width, height }, min);
    };
    return PanResponder.create({
      onStartShouldSetPanResponder: () => true,
      onMoveShouldSetPanResponder: () => true,
      onPanResponderMove: (e, g) => setDrawing(box(e, g, 1)),
      onPanResponderRelease: (e, g) => {
        setDrawing(null);
        const drawn = box(e, g);
        if (drawn) setBoxes((list) => (mode === 'crop' ? [drawn] : [...list, drawn]));
      },
      onPanResponderTerminate: () => setDrawing(null),
    }).panHandlers;
  }, [width, height, mode]);

  function start(next: EditMode) {
    setMode(next);
    setBoxes([]);
    setError(null);
  }

  function save() {
    const [first] = boxes;
    if (!size || !first || busy.current) return;
    busy.current = true;
    setWorking(true);
    const made =
      mode === 'cover'
        ? coverPicture({ view: picture.current, uri, size, boxes })
        : cropPhoto(uri, inPixels(first, size));
    void gate
      .serial(
        'edit',
        () => made,
        (res) => {
          busy.current = false;
          setWorking(false);
          if (!res.ok) return setError(res.code);
          start(null);
          onEdited(res.value);
        },
      )
      .catch(() => {
        busy.current = false;
        setWorking(false);
        setError('unreadable_image');
      });
  }

  const marks = drawing ? (mode === 'crop' ? [drawing] : [...boxes, drawing]) : boxes;
  const covers =
    mode === 'cover' && shown
      ? marks.map((box, i) => (
          <View
            key={i}
            testID={`screenshot-cover-${i}`}
            pointerEvents="none"
            className="absolute"
            // The same solid ink the web build fills covers with (cover.web.ts).
            style={{ ...place(box, shown), backgroundColor: color('foreground') }}
          />
        ))
      : null;
  const overlay =
    mode && shown ? (
      <>
        {mode === 'crop' && marks[0] ? (
          <View
            pointerEvents="none"
            className="border-primary dark:border-primary-dark absolute border-2"
            style={place(marks[0], shown)}
          />
        ) : null}
        <View
          testID="screenshot-drawing"
          className="absolute inset-0"
          {...decorative}
          {...handlers}
        />
      </>
    ) : null;
  return { mode, start, save, working, error, covers, overlay, ready: boxes.length > 0 };
}
