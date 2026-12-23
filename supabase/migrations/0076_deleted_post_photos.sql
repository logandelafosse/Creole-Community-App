-- 0076 deleted post photos (#169 follow-up): media-cleanup removes the photos of a post
-- its author deleted.
--
-- A delete is soft (state = 'deleted'), and the post still lists its photos in
-- photo_media_ids, which media.referrers names, so media.orphans() never treated them as
-- unused and the files stayed until the account was purged.
--
-- media.referrers now names content.live_post_photos, not content.posts. The view holds
-- the photo ids of every post except a deleted one, and a deleted one keeps its photos
-- while moderation evidence snapshots that post, so a reported post's record survives
-- its author deleting it. Held and hidden posts stay in the view: moderation can
-- reverse them. Nothing restores a deleted post. media stays unaware of content (the
-- registry already points at schema, table and column).
--
-- Retention, stated plainly. Evidence that snapshots a deleted post keeps its photos
-- until the AUTHOR'S ACCOUNT IS PURGED, not for 365 days: moderation.expire_evidence
-- deletes only tombstoned evidence. A reported COMMENT on a deleted post keeps that
-- post's photos too (comment_snapshot carries post_id). Both err on the side of keeping
-- files until the owner decides retention.
--
-- The view selects plain rows, so it is auto-updatable and media.purge_account still
-- strips an account's media ids from the live posts through it. A deleted post of a
-- purged account keeps ids of media rows that no longer exist; nothing reads them.
--
-- Security summary: one view, owned by the migration role like the tables, with no
-- grants to anon or authenticated (revoked below); only media.orphans (invoker) and
-- purge read it. service_role gets select: information_schema.columns lists only
-- columns the caller can use, so without it the referrer would drop out of
-- media.orphans' join and every live post photo would be listed as an orphan.

create view content.live_post_photos as
  select p.photo_media_ids
  from content.posts p
  where p.state <> 'deleted'
     or exists (
       select from moderation.evidence e where e.snapshot ->> 'post_id' = p.post_id::text);

revoke all on content.live_post_photos from public, anon, authenticated;
grant select on content.live_post_photos to service_role;

update media.referrers
set table_name = 'live_post_photos'
where table_schema = 'content' and table_name = 'posts' and column_name = 'photo_media_ids';
