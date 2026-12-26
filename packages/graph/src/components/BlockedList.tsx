import { t, term } from '@kv/localization';

import { UndoList, type UndoListProps } from './UndoList';

export type BlockedListProps = Pick<UndoListProps, 'items' | 'busyId' | 'avatarUri'> & {
  /** Unblocks one actor (see UndoList's onUndo). */
  onUnblock: UndoListProps['onUndo'];
};

/** The people and pages the caller blocks, each with Unblock. */
export function BlockedList({ onUnblock, ...list }: BlockedListProps) {
  return (
    <UndoList
      {...list}
      undoLabel={term('graph.unblock')}
      undoNamed={(name) => t('graph.unblockNamed', { name })}
      testIDPrefix="unblock"
      emptyTitle={term('graph.blockedEmptyTitle')}
      emptyBody={term('graph.blockedEmptyBody')}
      onUndo={onUnblock}
    />
  );
}
