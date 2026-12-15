import { term } from '@kv/localization';
import { Button } from '@kv/ui/native';

import type { Relationship } from '../index';

export type FollowButtonProps = {
  relationship: Relationship;
  onFollow: () => void;
  onUnfollow: () => void;
  busy?: boolean;
  className?: string;
};

/**
 * Follow, or Following (press to unfollow). Nothing while the caller blocks
 * the actor: the actor menu offers Unblock instead.
 */
export function FollowButton({
  relationship,
  onFollow,
  onUnfollow,
  busy = false,
  className,
}: FollowButtonProps) {
  if (relationship.blocking) return null;
  return relationship.following ? (
    <Button
      testID="follow-button"
      variant="secondary"
      label={term('graph.following')}
      disabled={busy}
      onPress={onUnfollow}
      className={className}
    />
  ) : (
    <Button
      testID="follow-button"
      label={term(relationship.followedBy ? 'graph.followBack' : 'graph.follow')}
      disabled={busy}
      onPress={onFollow}
      className={className}
    />
  );
}
