import { t, term } from '@kv/localization';
import { Button } from '@kv/ui/native';

import { UndoList, type UndoListProps } from './UndoList';

export type MutedListProps = Pick<UndoListProps, 'items' | 'avatarUri'> & {
  /** Unmutes one actor (see UndoList's onUndo). */
  onUnmute: UndoListProps['onUndo'];
  /** Loads the next page; leave out when there is none. */
  onMore?: () => void;
  loadingMore?: boolean;
};

/** The people and pages the caller mutes, each with Unmute. */
export function MutedList({ onUnmute, onMore, loadingMore = false, ...list }: MutedListProps) {
  return (
    <UndoList
      {...list}
      undoLabel={term('graph.unmute')}
      undoNamed={(name) => t('graph.unmuteNamed', { name })}
      testIDPrefix="unmute"
      emptyTitle={term('graph.mutedEmptyTitle')}
      emptyBody={term('graph.mutedEmptyBody')}
      onUndo={onUnmute}
      footer={
        onMore ? (
          <Button
            testID="muted-list-more"
            variant="secondary"
            label={term('graph.showMore')}
            disabled={loadingMore}
            onPress={onMore}
          />
        ) : null
      }
    />
  );
}
