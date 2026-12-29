import { shownLabel, type Shown } from '@kv/localization';
import { ShownText } from '@kv/localization/native';
import { Pressable } from 'react-native';

import { ariaState } from '../a11y';
import { cn } from '../cn';
import { softShadow } from '../tokens';
import { useOnCard } from './OnCard';
import { Text } from './Text';

export type ChipProps = {
  label: Shown;
  selected: boolean;
  onPress: () => void;
  /** checkbox for multiple choice (default), radio for one of a set. */
  role?: 'checkbox' | 'radio';
  /** Shown faded and ignores presses (while the screen is busy). */
  disabled?: boolean;
  testID?: string;
  className?: string;
};

// A pill toggle for filters and choices. Selected chips are iris purple with
// white text; the others are white with a soft shadow, or lavender on a card.
export function Chip({
  label,
  selected,
  onPress,
  role = 'checkbox',
  disabled = false,
  testID,
  className,
}: ChipProps) {
  // On a white card an unselected chip is lavender, without the shadow.
  const onCard = useOnCard();
  return (
    <Pressable
      accessibilityRole={role}
      accessibilityLabel={shownLabel(label)}
      {...ariaState({ checked: selected, disabled })}
      disabled={disabled}
      onPress={onPress}
      testID={testID}
      className={cn(
        'min-h-11 min-w-11 max-w-full flex-row items-center justify-center rounded-full px-4 py-2 active:scale-[0.97]',
        selected
          ? 'bg-selected dark:bg-selected-dark'
          : onCard
            ? 'bg-muted dark:bg-muted-dark'
            : 'bg-card dark:bg-card-dark',
        disabled && 'opacity-50',
        className,
      )}
      style={selected || onCard ? undefined : softShadow}
    >
      <Text
        tone="inherit"
        className={cn(
          'shrink font-body-bold text-label',
          selected
            ? 'text-selected-foreground dark:text-selected-foreground-dark'
            : 'text-foreground dark:text-foreground-dark',
        )}
      >
        <ShownText value={label} />
      </Text>
    </Pressable>
  );
}
