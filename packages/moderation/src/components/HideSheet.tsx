// Hide a post or a comment straight from its menu (K89), for a group's
// organizers: a note for the record, then Hide. The server checks that the
// subject is in a group the caller organizes and is not their own; an open
// case on it closes with the hide.
import type { Client } from '@kv/kernel';
import { term } from '@kv/localization';

import { act } from '../index';
import { NoteSheet } from './NoteSheet';

export type HideSheetProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  client: Client;
  subjectType: 'post' | 'comment';
  subjectId: string;
  /** After the hide: the app drops the post or comment from view. */
  onHidden: () => void;
};

export function HideSheet({ client, subjectType, subjectId, onHidden, ...sheet }: HideSheetProps) {
  return (
    <NoteSheet
      {...sheet}
      id="hide"
      title={term(
        subjectType === 'post' ? 'moderation.hide.postTitle' : 'moderation.hide.commentTitle',
      )}
      description={term('moderation.hide.body')}
      confirm={term('moderation.hide.confirm')}
      submit={(note) => act(client, { subjectType, subjectId }, 'hide', note)}
      onDone={() => onHidden()}
    />
  );
}
