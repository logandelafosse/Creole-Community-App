import { Text, type TextProps } from 'react-native';

import {
  isMarked,
  shownLabel,
  shownMarked,
  shownText,
  t,
  useUiLanguage,
  type Shown,
  type TKey,
  type TParams,
} from '../index';

/** The sign after a label that has no checked term in the UI language. */
export const MARK = '*';

/** The marker: a small sign the screen reader skips (the label's own name says it). */
function Marker() {
  return (
    <Text
      testID="term-marker"
      className="text-xs"
      accessibilityElementsHidden
      importantForAccessibility="no"
    >
      {MARK}
    </Text>
  );
}

export type TermProps = Omit<TextProps, 'children'> & {
  k: TKey;
  params?: TParams;
  className?: string;
};

/**
 * Text for a catalog key. With fr, lou or es selected and no checked term, it shows the
 * English text and the marker. Put it inside a kit <Text> to take that text's style.
 */
export function Term({ k, params, ...props }: TermProps) {
  useUiLanguage();
  const marked = isMarked(k);
  return (
    <Text accessibilityLabel={shownLabel({ k, params })} {...props}>
      {t(k, params)}
      {marked ? <Marker /> : null}
    </Text>
  );
}

/** Text a kit component shows: a catalog key as <Term>, or a data string as is. */
export function ShownText({ value }: { value: Shown }) {
  useUiLanguage();
  if (typeof value === 'string') return <>{value}</>;
  return (
    <>
      {shownText(value)}
      {shownMarked(value) ? <Marker /> : null}
    </>
  );
}
