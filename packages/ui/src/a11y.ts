import { AccessibilityInfo, Platform, type AccessibilityState } from 'react-native';

type AriaState = {
  'aria-busy'?: boolean;
  'aria-checked'?: boolean | 'mixed';
  'aria-disabled'?: boolean;
  'aria-expanded'?: boolean;
  'aria-selected'?: boolean;
};

/**
 * A control's state as aria-* props, the one way the kit gives a state.
 * react-native-web reads these but not accessibilityState (only its disabled),
 * so a web screen reader would not hear checked, selected or expanded. React
 * Native's Pressable turns the same props into the accessibility state on iOS
 * and Android.
 */
export function ariaState(state: AccessibilityState | undefined): AriaState {
  if (!state) return {};
  const aria: AriaState = {
    'aria-busy': state.busy,
    'aria-checked': state.checked,
    'aria-disabled': state.disabled,
    'aria-expanded': state.expanded,
    'aria-selected': state.selected,
  };
  return Object.fromEntries(
    Object.entries(aria).filter(([, value]) => value !== undefined),
  ) as AriaState;
}

/**
 * A press that turns something on or off, such as Like: a toggle button on
 * iOS and Android, and on the web (which has no toggle button role) a button
 * with aria-pressed.
 */
export function toggleA11y(on: boolean) {
  return Platform.OS === 'web'
    ? ({ accessibilityRole: 'button', 'aria-pressed': on } as const)
    : ({ accessibilityRole: 'togglebutton', accessibilityState: { checked: on } } as const);
}

/**
 * Moves screen-reader focus to something that just appeared, such as the
 * heading of a result or an alert: on the web, keyboard focus, so give that
 * element focusTarget's props too.
 */
export function moveFocus(node: unknown): void {
  if (!node) return;
  if (Platform.OS === 'web') (node as { focus?: () => void }).focus?.();
  else AccessibilityInfo.sendAccessibilityEvent(node as never, 'focus');
}

/** On the web, lets moveFocus reach an element that is not a control, without adding a tab stop. */
export const focusTarget = Platform.OS === 'web' ? ({ tabIndex: -1 } as const) : {};

/**
 * Says a short status aloud, such as "Keep the app open". iOS has no live
 * regions, so it hears this; the web and Android hear the status from an
 * element with accessibilityLiveRegion that stays mounted while its text
 * changes, so they are not told twice.
 */
export function announce(message: string): void {
  if (Platform.OS === 'ios') AccessibilityInfo.announceForAccessibility(message);
}

/**
 * The language a screen reader should read an element in (`en`, `lou`): `lang`
 * on the web, the voice on iOS. Android has no such setting for one element.
 */
export function spokenIn(language: string | null | undefined) {
  if (!language) return {};
  return Platform.OS === 'web' ? { lang: language } : { accessibilityLanguage: language };
}

/** Hides a decorative part, such as an icon beside words that say the same, on every platform. */
export const decorative = {
  'aria-hidden': true,
  accessibilityElementsHidden: true,
  importantForAccessibility: 'no-hide-descendants',
} as const;
