import type { GroupCard } from '../index';
import { GroupSummary } from './GroupSummary';

export type GroupRowProps = {
  group: GroupCard;
  /** The group's photo; the app supplies it (groups may not use media). */
  photoUri?: string | null;
  onOpen: () => void;
};

/** A group in a list: its card as one button that opens the group. */
export function GroupRow(props: GroupRowProps) {
  return <GroupSummary {...props} />;
}
