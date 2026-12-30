# Who can see and do what

Written from the database by `npm run types:gen`. Don't edit it. CI fails when it doesn't match the migrations, and a pull request that takes a protection away here waits for the owner ([Changes that wait for the owner](../agents/owner-review.md)).

**Visitors** haven't signed in. **Members** have, whatever the state of their account: the checks inside each function decide about suspended members, moderators and admins. **The server** is the app's own functions.

Photos in the `media` storage bucket are open to anyone who has their address ([Data and security](../data-and-security.md)). The row rules here don't cover that.

## What visitors can call

| Function | Runs with |
| --- | --- |
| `api.feedback_settings()` | the caller's rights |
| `api.list_sign_in_methods()` | the caller's rights |

## What members can call

| Function | Runs with |
| --- | --- |
| `api.accept_rules(integer)` | the owner's rights |
| `api.act(jsonb, text, text, timestamp with time zone)` | the owner's rights |
| `api.actor_groups(uuid)` | the owner's rights |
| `api.add_comment(uuid, text, uuid, uuid)` | the owner's rights |
| `api.add_to_group_chat(uuid, uuid)` | the owner's rights |
| `api.approve_account(uuid, boolean)` | the owner's rights |
| `api.block(uuid)` | the owner's rights |
| `api.can_create_group()` | the owner's rights |
| `api.can_message(uuid)` | the owner's rights |
| `api.cancel_deletion()` | the owner's rights |
| `api.cancel_event(uuid)` | the owner's rights |
| `api.cancel_invite_code(bigint)` | the owner's rights |
| `api.create_event(jsonb, uuid)` | the owner's rights |
| `api.create_group(text, text, uuid, text, text, uuid)` | the owner's rights |
| `api.create_group_chat(uuid[], text)` | the owner's rights |
| `api.create_invite_codes(integer, integer, timestamp with time zone)` | the owner's rights |
| `api.create_post(uuid, text, text, uuid[], text, uuid, uuid)` | the owner's rights |
| `api.decide_claim(uuid, boolean, text)` | the owner's rights |
| `api.decide_join_request(uuid, boolean)` | the owner's rights |
| `api.delete_comment(uuid)` | the owner's rights |
| `api.delete_post(uuid)` | the owner's rights |
| `api.edit_post(uuid, text, text)` | the owner's rights |
| `api.feedback_member_code()` | the owner's rights |
| `api.feedback_quota()` | the owner's rights |
| `api.feedback_settings()` | the caller's rights |
| `api.finish_suggestions()` | the owner's rights |
| `api.follow(uuid)` | the owner's rights |
| `api.follow_counts(uuid)` | the owner's rights |
| `api.followers(uuid, timestamp with time zone, uuid, integer)` | the owner's rights |
| `api.following(uuid, timestamp with time zone, uuid, integer)` | the owner's rights |
| `api.get_case(uuid)` | the owner's rights |
| `api.get_event(uuid)` | the owner's rights |
| `api.get_gate()` | the owner's rights |
| `api.get_group(uuid)` | the owner's rights |
| `api.get_invite_default_days()` | the owner's rights |
| `api.get_message_policy()` | the owner's rights |
| `api.get_my_roles()` | the caller's rights |
| `api.get_post(uuid)` | the owner's rights |
| `api.get_preferences()` | the owner's rights |
| `api.get_resource(uuid)` | the owner's rights |
| `api.get_revisions(uuid)` | the owner's rights |
| `api.get_rules(text)` | the owner's rights |
| `api.get_signup_mode()` | the owner's rights |
| `api.get_subscribe_url()` | the owner's rights |
| `api.get_suggestions()` | the owner's rights |
| `api.get_timeline(text, uuid, text)` | the owner's rights |
| `api.group_chat_max()` | the owner's rights |
| `api.group_chat_people(uuid)` | the owner's rights |
| `api.group_members(uuid, timestamp with time zone, uuid, integer)` | the owner's rights |
| `api.group_view(uuid)` | the owner's rights |
| `api.join(uuid)` | the owner's rights |
| `api.leave(uuid)` | the owner's rights |
| `api.leave_conversation(uuid)` | the owner's rights |
| `api.list_actions(jsonb, text)` | the owner's rights |
| `api.list_article_sections()` | the owner's rights |
| `api.list_articles(text, text)` | the owner's rights |
| `api.list_claims(text)` | the owner's rights |
| `api.list_comments(uuid, timestamp with time zone, uuid, integer)` | the owner's rights |
| `api.list_conversations(timestamp with time zone, uuid)` | the owner's rights |
| `api.list_events(text, uuid, text)` | the owner's rights |
| `api.list_invite_codes(bigint)` | the owner's rights |
| `api.list_invite_uses(bigint)` | the owner's rights |
| `api.list_join_requests(uuid)` | the owner's rights |
| `api.list_learning_resources(text, text)` | the owner's rights |
| `api.list_messages(uuid, timestamp with time zone, uuid)` | the owner's rights |
| `api.list_notifications(timestamp with time zone, uuid)` | the owner's rights |
| `api.list_organizations(text, text, text)` | the owner's rights |
| `api.list_pending_accounts()` | the owner's rights |
| `api.list_people(text, text, boolean, text)` | the owner's rights |
| `api.list_queue(text, uuid, text)` | the owner's rights |
| `api.list_sign_in_methods()` | the caller's rights |
| `api.list_staff(text)` | the owner's rights |
| `api.list_word_filter()` | the owner's rights |
| `api.mark_read(uuid, uuid)` | the owner's rights |
| `api.mark_seen(uuid)` | the owner's rights |
| `api.mute(uuid)` | the owner's rights |
| `api.my_blocked()` | the owner's rights |
| `api.my_muted(timestamp with time zone, uuid, integer)` | the owner's rights |
| `api.open_direct(uuid)` | the owner's rights |
| `api.postable_groups()` | the owner's rights |
| `api.publish_rules(text, text, text)` | the owner's rights |
| `api.react(text, uuid, text)` | the owner's rights |
| `api.redeem_invite(text)` | the owner's rights |
| `api.register_media(uuid, text, integer, integer, integer)` | the owner's rights |
| `api.register_push_token(text, text)` | the owner's rights |
| `api.relationship(uuid)` | the owner's rights |
| `api.remove_member(uuid, uuid)` | the owner's rights |
| `api.remove_push_token(text)` | the owner's rights |
| `api.report(text, uuid, text, text)` | the owner's rights |
| `api.request_deletion()` | the owner's rights |
| `api.request_link_preview(text)` | the owner's rights |
| `api.save_ui_language(text)` | the owner's rights |
| `api.search_groups(text, text, uuid, integer)` | the owner's rights |
| `api.search_resources(text, text, text, text)` | the owner's rights |
| `api.send(uuid, text, uuid)` | the owner's rights |
| `api.set_going(uuid, boolean)` | the owner's rights |
| `api.set_group_photo(uuid, uuid)` | the owner's rights |
| `api.set_message_policy(text)` | the owner's rights |
| `api.set_organizer(uuid, uuid, boolean)` | the owner's rights |
| `api.set_preference(text, boolean)` | the owner's rights |
| `api.set_role(uuid, text, boolean)` | the owner's rights |
| `api.set_signup_mode(text)` | the owner's rights |
| `api.set_suggestions(jsonb)` | the owner's rights |
| `api.submit_age_check(integer, integer, text)` | the owner's rights |
| `api.submit_claim(uuid, text, uuid[])` | the owner's rights |
| `api.suggestions_due()` | the owner's rights |
| `api.touch_active_day()` | the owner's rights |
| `api.unblock(uuid)` | the owner's rights |
| `api.undo_action(bigint, text)` | the owner's rights |
| `api.unfollow(uuid)` | the owner's rights |
| `api.unmute(uuid)` | the owner's rights |
| `api.update_event(uuid, jsonb)` | the owner's rights |
| `api.update_my_profile(jsonb)` | the owner's rights |
| `api.update_page(uuid, jsonb)` | the owner's rights |
| `api.update_word_filter(jsonb)` | the owner's rights |

## What only the server can call

| Function |
| --- |
| `api.admit_apple_token(uuid)` |
| `api.admit_feedback(uuid, uuid, text, text, text, text, boolean, boolean, text, uuid[])` |
| `api.apple_refresh_token(uuid)` |
| `api.deliver_notifications(bigint)` |
| `api.drop_push_tokens(bigint)` |
| `api.due_purges()` |
| `api.enroll_robots(uuid, uuid, uuid)` |
| `api.give_back_sli_days(jsonb)` |
| `api.health_alerts()` |
| `api.health_checks()` |
| `api.health_pulse()` |
| `api.import_source(text, jsonb, text)` |
| `api.job_finish(bigint, text, jsonb, text)` |
| `api.job_start(text)` |
| `api.mark_alerts(jsonb)` |
| `api.media_forget(uuid[])` |
| `api.media_orphans(integer)` |
| `api.media_unrecognised_uploads()` |
| `api.media_unregistered_uploads(integer)` |
| `api.next_feedback_erasures()` |
| `api.outbox_claim(integer)` |
| `api.outbox_delivered(bigint[])` |
| `api.outbox_failed(bigint, text)` |
| `api.outbox_release(bigint[])` |
| `api.outbox_status()` |
| `api.photo_backup_claim(text, integer)` |
| `api.photo_backup_copied(jsonb, boolean)` |
| `api.photo_backup_expired(integer)` |
| `api.photo_backup_forget(jsonb)` |
| `api.photo_backup_state()` |
| `api.photo_backup_store_ok(text)` |
| `api.photo_backup_unchecked(integer)` |
| `api.purge_account(uuid)` |
| `api.push_claim()` |
| `api.push_done(jsonb)` |
| `api.push_receipts_due()` |
| `api.record_feedback_erasure(bigint, text, text)` |
| `api.record_feedback_issue(uuid, integer)` |
| `api.record_receipts(jsonb)` |
| `api.record_screening(text, uuid, text, jsonb)` |
| `api.robots()` |
| `api.robots_tidy()` |
| `api.save_link_preview(text, text, text, text)` |
| `api.screening_backlog(integer, integer)` |
| `api.screening_subject(text, uuid)` |
| `api.screening_timeout_ms()` |
| `api.sli_report(integer, date)` |
| `api.store_apple_token(uuid, text)` |
| `api.sync_events(text, jsonb, text)` |
| `api.sync_feed(uuid, jsonb, text, text, text, boolean)` |
| `api.sync_source(text, jsonb, text)` |
| `api.take_sli_days()` |
| `api.weekly_report(date)` |

## Views

A view that answers with the caller's rights shows only the rows that the row rules below allow.

| View | Visitors can | Members can | Answers with | Checks inside |
| --- | --- | --- | --- | --- |
| `api.actor_view` | nothing | read | the caller's rights | `actors.actor_of`, `auth.uid x6`, `graph.blocked_between`, `graph.sees_past_block`, `moderation.is_hidden('profile')` |
| `api.media_view` | nothing | read | the caller's rights | none |
| `api.my_actors` | nothing | read | the caller's rights | `auth.uid` |
| `api.my_claims` | nothing | read | the caller's rights | `auth.uid` |
| `api.my_profile` | nothing | read | the caller's rights | `auth.uid` |
| `api.organization_types` | nothing | read | the caller's rights | none |
| `content.comments_visible` | nothing | read | the caller's rights | `auth.uid`, `content.comment_visible_to` |
| `content.live_post_photos` | nothing | nothing | **the owner's rights** | none |
| `content.posts_visible` | nothing | read | the caller's rights | `auth.uid`, `content.visible_to` |
| `feedback.public_settings` | read | read | **the owner's rights** | none |
| `moderation.open_case_photos` | nothing | nothing | **the owner's rights** | none |

## Tables that visitors or members can reach

Only through the app's own views and functions: the API doesn't offer these tables.

| Table | Visitors can | Members can | Row rules |
| --- | --- | --- | --- |
| `actors.actors` | nothing | read | on |
| `actors.claims` | nothing | read | on |
| `actors.member_profiles` | nothing | read | on |
| `actors.organization_types` | nothing | read | on |
| `actors.page_roles` | nothing | read | on |
| `actors.pages` | nothing | read | on |
| `content.comments` | nothing | read | on |
| `content.posts` | nothing | read | on |
| `identity.accounts` | nothing | read | on |
| `identity.active_days` | nothing | read | on |
| `identity.roles` | nothing | read | on |
| `identity.rules_acceptances` | nothing | read | on |
| `identity.rules_versions` | nothing | read | on |
| `identity.sign_in_methods` | read | read | on |
| `media.media` | nothing | read | on |

## Row rules

| Table | Rule | For | To | Which rows | What they may write |
| --- | --- | --- | --- | --- | --- |
| `actors.actors` | `actors_active` | members | select | `((status = 'active'::text) AND ( SELECT identity.can_participate(( SELECT auth.uid() AS uid)) AS can_participate))` |  |
| `actors.claims` | `claims_own` | members | select | `(account_id = ( SELECT auth.uid() AS uid))` |  |
| `actors.member_profiles` | `member_profiles_visible` | members | select | `(actor_id IN ( SELECT a.actor_id FROM actors.actors a))` |  |
| `actors.organization_types` | `organization_types_all` | members | select | `true` |  |
| `actors.page_roles` | `page_roles_own` | members | select | `(account_id = ( SELECT auth.uid() AS uid))` |  |
| `actors.pages` | `pages_visible` | members | select | `(actor_id IN ( SELECT a.actor_id FROM actors.actors a))` |  |
| `content.comments` | `comments_visible` | members | select | `content.comment_visible_to(( SELECT auth.uid() AS uid), comments.*)` |  |
| `content.posts` | `posts_visible` | members | select | `content.visible_to(( SELECT auth.uid() AS uid), posts.*)` |  |
| `identity.accounts` | `accounts_own` | members | select | `(account_id = ( SELECT auth.uid() AS uid))` |  |
| `identity.active_days` | `active_days_own` | members | select | `(account_id = ( SELECT auth.uid() AS uid))` |  |
| `identity.roles` | `roles_own` | members | select | `(account_id = ( SELECT auth.uid() AS uid))` |  |
| `identity.rules_acceptances` | `rules_acceptances_own` | members | select | `(account_id = ( SELECT auth.uid() AS uid))` |  |
| `identity.rules_versions` | `rules_versions_published` | members | select | `(published_at <= now())` |  |
| `identity.sign_in_methods` | `sign_in_methods_enabled` | visitors and members | select | `enabled` |  |
| `media.media` | `media_case_photos` | members | select | `((purpose = ANY (ARRAY['post'::text, 'avatar'::text])) AND ( SELECT identity.can_participate(( SELECT auth.uid() AS uid)) AS can_participate) AND moderation.may_see_case_photo(media_id))` |  |
| `media.media` | `media_conversation_photos` | members | select | `((purpose = 'avatar'::text) AND ( SELECT identity.can_participate(( SELECT auth.uid() AS uid)) AS can_participate) AND messaging.avatar_visible(media_id))` |  |
| `media.media` | `media_group_photos` | members | select | `((purpose = 'group'::text) AND ( SELECT identity.can_participate(( SELECT auth.uid() AS uid)) AS can_participate) AND groups.photo_visible(media_id))` |  |
| `media.media` | `media_member_photos` | members | select | `((purpose = 'avatar'::text) AND ( SELECT identity.can_participate(( SELECT auth.uid() AS uid)) AS can_participate) AND groups.avatar_visible(media_id))` |  |
| `media.media` | `media_post_photos` | members | select | `((purpose = 'post'::text) AND ( SELECT identity.can_participate(( SELECT auth.uid() AS uid)) AS can_participate) AND content.post_photo_visible(media_id))` |  |
| `media.media` | `media_visible` | members | select | `(( SELECT identity.can_participate(( SELECT auth.uid() AS uid)) AS can_participate) AND ((owner_account_id = ( SELECT auth.uid() AS uid)) OR ((purpose = 'claim'::text) AND (( SELECT identity.has_role(( SELECT auth.uid() AS uid), 'moderator'::text) AS has_role) OR ( SELECT identity.has_role(( SELECT auth.uid() AS uid), 'admin'::text) AS has_role)))))` |  |
| `realtime.messages` | `kv_messaging_join` | members | select | `((extension = 'broadcast'::text) AND (topic = ( SELECT realtime.topic() AS topic)) AND ( SELECT messaging.may_join(( SELECT realtime.topic() AS topic)) AS may_join))` |  |
| `storage.objects` | `kv_claims_select` | members | select | `((bucket_id = 'claims'::text) AND ( SELECT identity.can_participate(( SELECT auth.uid() AS uid)) AS can_participate) AND (((storage.foldername(name))[1] = (( SELECT auth.uid() AS uid))::text) OR ( SELECT identity.has_role(( SELECT auth.uid() AS uid), 'moderator'::text) AS has_role) OR ( SELECT identity.has_role(( SELECT auth.uid() AS uid), 'admin'::text) AS has_role)))` |  |
| `storage.objects` | `kv_feedback_select` | members | select | `((bucket_id = 'feedback'::text) AND ( SELECT identity.can_participate(( SELECT auth.uid() AS uid)) AS can_participate) AND ((storage.foldername(name))[1] = (( SELECT auth.uid() AS uid))::text))` |  |
| `storage.objects` | `kv_media_insert_own` | members | insert |  | `((bucket_id = ANY (ARRAY['media'::text, 'claims'::text, 'posts'::text, 'feedback'::text])) AND ((storage.foldername(name))[1] = (( SELECT auth.uid() AS uid))::text) AND (name ~ '^[^/]+/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/(thumb\|feed\|full)\.jpg$'::text) AND ((bucket_id = ANY (ARRAY['media'::text, 'posts'::text])) OR (name ~~ '%/full.jpg'::text)) AND ( SELECT identity.can_participate(( SELECT auth.uid() AS uid)) AS can_participate))` |
| `storage.objects` | `kv_media_select_own` | members | select | `((bucket_id = 'media'::text) AND ((storage.foldername(name))[1] = (( SELECT auth.uid() AS uid))::text))` |  |
| `storage.objects` | `kv_posts_select` | members | select | `((bucket_id = 'posts'::text) AND ( SELECT identity.can_participate(( SELECT auth.uid() AS uid)) AS can_participate) AND (((storage.foldername(name))[1] = (( SELECT auth.uid() AS uid))::text) OR content.post_photo_visible( CASE WHEN ((storage.foldername(name))[2] ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'::text) THEN ((storage.foldername(name))[2])::uuid ELSE NULL::uuid END)))` |  |
| `storage.objects` | `kv_posts_select_case` | members | select | `((bucket_id = 'posts'::text) AND ( SELECT identity.can_participate(( SELECT auth.uid() AS uid)) AS can_participate) AND moderation.may_see_case_photo( CASE WHEN ((storage.foldername(name))[2] ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'::text) THEN ((storage.foldername(name))[2])::uuid ELSE NULL::uuid END))` |  |

## Tables that neither visitors nor members can reach

| Table | Row rules |
| --- | --- |
| `content.link_previews` | on |
| `content.post_revisions` | on |
| `content.reaction_kinds` | on |
| `content.reactions` | on |
| `content.subject_texts` | on |
| `events.events` | on |
| `events.reminders` | on |
| `events.rsvps` | on |
| `feed.feed_suggestions` | on |
| `feed.suggestions_done` | on |
| `feedback.erasures` | on |
| `feedback.issue_links` | on |
| `feedback.member_codes` | on |
| `feedback.submissions` | on |
| `graph.blocks` | on |
| `graph.follows` | on |
| `graph.mutes` | on |
| `groups.groups` | on |
| `groups.join_requests` | on |
| `groups.memberships` | on |
| `groups.removals` | on |
| `groups.robot_groups` | on |
| `identity.apple_token_attempts` | on |
| `identity.apple_tokens` | on |
| `identity.invite_attempts` | on |
| `identity.invite_codes` | on |
| `identity.invite_redemptions` | on |
| `identity.robots` | on |
| `kernel.config` | on |
| `kernel.domain_events` | on |
| `kernel.invariant_exemptions` | on |
| `kernel.job_runs` | on |
| `kernel.purge_steps` | on |
| `kernel.request_keys` | on |
| `kernel.write_rpcs` | on |
| `library.languages` | on |
| `library.providers` | on |
| `library.resource_types` | on |
| `library.resources` | on |
| `media.backups` | on |
| `media.referrers` | on |
| `messaging.conversations` | on |
| `messaging.message_policies` | on |
| `messaging.messages` | on |
| `messaging.participants` | on |
| `messaging.read_cursors` | on |
| `moderation.actions` | on |
| `moderation.cases` | on |
| `moderation.evidence` | on |
| `moderation.hidden_subjects` | on |
| `moderation.rate_counters` | on |
| `moderation.reason_codes` | on |
| `moderation.reports` | on |
| `moderation.robot_scopes` | on |
| `moderation.sanctions` | on |
| `moderation.scopes` | on |
| `moderation.screening_types` | on |
| `moderation.screenings` | on |
| `moderation.subject_types` | on |
| `moderation.word_filter` | on |
| `notifications.delivered_events` | on |
| `notifications.notification_types` | on |
| `notifications.notifications` | on |
| `notifications.preferences` | on |
| `notifications.push_queue` | on |
| `notifications.push_tickets` | on |
| `notifications.push_tokens` | on |
| `ops.alerts` | on |
| `ops.expectations` | on |
| `ops.sli_daily` | on |
| `ops.slis` | on |
| `sources.article_versions` | on |
| `sources.articles` | on |
| `sources.feed_state` | on |
| `sources.feeds` | on |
| `sources.sources` | on |
| `sources.sync_state` | on |

## Triggers

These run by themselves when a row changes. Some of them refuse a change that would break a rule. The last column changes when the code that runs does.

| Table | Trigger | When it runs | State | Code |
| --- | --- | --- | --- | --- |
| `auth.users` | `keep_password_empty_identity` | `BEFORE INSERT OR UPDATE OF encrypted_password ON auth.users FOR EACH ROW WHEN (((new.encrypted_password)::text <> ''::text)) EXECUTE FUNCTION identity.keep_password_empty()` | on | `c0408711` |
| `auth.users` | `on_auth_user_created_identity` | `AFTER INSERT ON auth.users FOR EACH ROW EXECUTE FUNCTION identity.on_auth_user_created()` | on | `e6fc1880` |
| `content.comments` | `comments_held` | `AFTER INSERT ON content.comments FOR EACH ROW WHEN ((new.state = 'held'::text)) EXECUTE FUNCTION content.open_hold_case()` | on | `88511f30` |
| `content.posts` | `posts_held` | `AFTER INSERT OR UPDATE OF text, subject_preview ON content.posts FOR EACH ROW WHEN ((new.state = 'held'::text)) EXECUTE FUNCTION content.open_hold_case()` | on | `88511f30` |
| `events.events` | `events_check_times` | `BEFORE INSERT OR UPDATE OF starts_at, ends_at ON events.events FOR EACH ROW EXECUTE FUNCTION events.check_times()` | on | `5fbcf47f` |
| `feedback.issue_links` | `queue_erasure` | `BEFORE DELETE ON feedback.issue_links FOR EACH ROW EXECUTE FUNCTION feedback.queue_link_erasure()` | on | `a8f1b183` |
| `feedback.submissions` | `queue_erasure` | `BEFORE DELETE ON feedback.submissions FOR EACH ROW EXECUTE FUNCTION feedback.queue_item_erasure()` | on | `aa6c8df5` |
| `groups.robot_groups` | `mark_robot_scope` | `AFTER INSERT ON groups.robot_groups FOR EACH ROW EXECUTE FUNCTION groups.mark_robot_scope()` | on | `9ea12938` |
| `identity.accounts` | `accounts_guard_access_state` | `BEFORE INSERT OR UPDATE ON identity.accounts FOR EACH ROW EXECUTE FUNCTION identity.guard_access_state()` | on | `71747864` |
| `identity.accounts` | `accounts_member_actor` | `AFTER UPDATE OF access_state ON identity.accounts FOR EACH ROW WHEN ((old.access_state IS DISTINCT FROM new.access_state)) EXECUTE FUNCTION actors.on_account_state()` | on | `b0d566ec` |
| `identity.apple_tokens` | `apple_token_gone` | `AFTER DELETE ON identity.apple_tokens FOR EACH ROW EXECUTE FUNCTION identity.apple_token_gone()` | on | `8f6a4960` |
| `kernel.config` | `guard_config` | `BEFORE INSERT OR UPDATE OF key, value ON kernel.config FOR EACH ROW EXECUTE FUNCTION kernel.guard_config()` | on | `f5e1e0fd` |
| `messaging.messages` | `messages_broadcast` | `AFTER INSERT OR UPDATE OF state ON messaging.messages FOR EACH ROW EXECUTE FUNCTION messaging.broadcast_message()` | on | `17107952` |
| `moderation.actions` | `actions_append_only` | `BEFORE DELETE OR UPDATE ON moderation.actions FOR EACH ROW EXECUTE FUNCTION moderation.actions_append_only()` | on | `908acc42` |
| `moderation.actions` | `actions_no_truncate` | `BEFORE TRUNCATE ON moderation.actions FOR EACH STATEMENT EXECUTE FUNCTION moderation.actions_append_only()` | on | `908acc42` |
| `moderation.actions` | `actions_subject_account` | `BEFORE INSERT ON moderation.actions FOR EACH ROW EXECUTE FUNCTION moderation.actions_subject_account()` | on | `7b3dbbde` |
| `moderation.cases` | `mark_robot_case` | `BEFORE INSERT ON moderation.cases FOR EACH ROW EXECUTE FUNCTION moderation.mark_robot_case()` | on | `2318ec2c` |
| `moderation.evidence` | `evidence_account` | `BEFORE INSERT ON moderation.evidence FOR EACH ROW EXECUTE FUNCTION moderation.evidence_account()` | on | `cff0d0c1` |
| `notifications.notifications` | `queue_push` | `AFTER INSERT OR UPDATE OF created_at ON notifications.notifications FOR EACH ROW EXECUTE FUNCTION notifications.queue_push()` | on | `3d8ecb7a` |
| `sources.feed_state` | `roll_up_feeds` | `AFTER UPDATE OF last_ok_at, last_error ON sources.feed_state FOR EACH ROW EXECUTE FUNCTION sources.on_feed_change()` | on | `cd965ddb` |
| `sources.feeds` | `roll_up_feeds` | `AFTER INSERT OR DELETE OR UPDATE OF state ON sources.feeds FOR EACH ROW EXECUTE FUNCTION sources.on_feed_change()` | on | `cd965ddb` |

## Functions behind the API that members' own rights can run

The row rules and views need most of these, and the rest are older. The API doesn't offer them.

| Function | Who |
| --- | --- |
| `actors.actor_of(uuid)` | members |
| `actors.can_act_as(uuid, uuid)` | members |
| `content.comment_visible_to(uuid, content.comments)` | members |
| `content.post_photo_visible(uuid)` | members |
| `content.visible_to(uuid, content.posts)` | members |
| `graph.blocked_between(uuid, uuid)` | members |
| `graph.follows(uuid, uuid)` | members |
| `graph.hidden_between(uuid, uuid)` | members |
| `graph.may_ask_about(uuid)` | members |
| `graph.sees_past_block(uuid, uuid)` | members |
| `groups.avatar_visible(uuid)` | members |
| `groups.can_post(uuid, uuid)` | members |
| `groups.can_view(uuid, uuid)` | members |
| `groups.is_organizer(uuid, uuid)` | members |
| `groups.may_ask_about(uuid)` | members |
| `groups.member_group_ids(uuid)` | members |
| `groups.photo_visible(uuid)` | members |
| `groups.sees_past_block(uuid, uuid, uuid)` | members |
| `identity.active_days(uuid)` | members |
| `identity.can_participate(uuid)` | members |
| `identity.has_role(uuid, text)` | members |
| `identity.participation_problem(uuid)` | members |
| `identity.require_participant(uuid)` | members |
| `messaging.avatar_visible(uuid)` | members |
| `messaging.may_join(text)` | members |
| `moderation.admit(text, text)` | members |
| `moderation.is_hidden(text, uuid)` | members |
| `moderation.may_see_case_photo(uuid)` | members |
| `moderation.require(moderation.admission)` | members |

## The checks inside each function

Each call to a function that says who is asking, or that can refuse, with the fixed words in it, and each refusal the function itself can give (`kv:%` when another function chose which). A function with no check of its own says "none": the functions that call it, or that it calls, ask instead. This can't tell whether a check is still used the right way: the tests do that.

| Function | Checks and refusals |
| --- | --- |
| `actors.actor_of(uuid)` | none |
| `actors.can_act_as(uuid, uuid)` | none |
| `actors.decide_claim(uuid, uuid, boolean, text)` | `identity.can_participate`, `identity.require_participant`, `moderation.admit('claim_decision')`, `moderation.global_authority`, `moderation.is_hidden('profile')`, `moderation.require('claim_decision')`, `kv:already_decided`, `kv:conflict`, `kv:forbidden x2`, `kv:invalid`, `kv:invalid_transition`, `kv:not_found x2` |
| `actors.decode_cursor(text)` | `kv:invalid x3` |
| `actors.encode_cursor(text, uuid)` | none |
| `actors.hidden_robot(uuid, uuid)` | none |
| `actors.list_claims(uuid, text)` | `identity.require_participant`, `moderation.global_authority`, `kv:forbidden`, `kv:invalid` |
| `actors.list_organizations(uuid, text, text, text)` | `actors.actor_of`, `graph.follows`, `graph.hidden_between`, `identity.require_participant`, `moderation.is_hidden('profile')`, `kv:invalid` |
| `actors.list_people(uuid, text, text, boolean, text)` | `actors.actor_of`, `graph.hidden_between`, `identity.require_participant`, `moderation.is_hidden('profile')` |
| `actors.on_account_state()` | none |
| `actors.profile_owner(uuid)` | none |
| `actors.profile_scope(uuid)` | none |
| `actors.profile_set_hidden(uuid, boolean)` | none |
| `actors.profile_snapshot(uuid)` | none |
| `actors.purge_account(uuid)` | `actors.actor_of` |
| `actors.submit_claim(uuid, uuid, text, uuid[])` | `identity.is_robot`, `identity.require_participant`, `moderation.admit('claim')`, `moderation.is_hidden('profile')`, `moderation.require('claim')`, `kv:conflict x2`, `kv:forbidden`, `kv:invalid`, `kv:not_found`, `kv:too_many_photos` |
| `actors.update_my_profile(uuid, jsonb)` | `actors.actor_of`, `identity.require_participant`, `moderation.admit('profile', ' ', 'display_name', 'bio', 'place')`, `moderation.require('profile', ' ', 'display_name', 'bio', 'place')`, `kv:invalid x3`, `kv:not_found` |
| `actors.update_page(uuid, uuid, jsonb)` | `actors.can_act_as`, `identity.require_participant`, `moderation.admit('page', ' ', 'name', 'description', '{}', ' ', 'lax $.contact.*', 'lax $.links[*]', 'lax $.hours.*')`, `moderation.require('page', ' ', 'name', 'description', '{}', ' ', 'lax $.contact.*', 'lax $.links[*]', 'lax $.hours.*')`, `kv:forbidden`, `kv:invalid x6`, `kv:not_found` |
| `actors.upsert_organization(text, text, text, text, text, jsonb, text[])` | `kv:invalid` |
| `api.accept_rules(integer)` | `auth.uid`, `identity.advance('rules_accepted')`, `kv:invalid_transition`, `kv:not_found`, `kv:rules_outdated`, `kv:unauthenticated` |
| `api.act(jsonb, text, text, timestamp with time zone)` | `auth.uid x3`, `moderation.act`, `moderation.check_seen`, `kv:unauthenticated` |
| `api.actor_groups(uuid)` | `auth.uid x2`, `kv:unauthenticated` |
| `api.add_comment(uuid, text, uuid, uuid)` | `auth.uid`, `content.add_comment`, `kernel.first_result('add_comment')`, `kv:unauthenticated` |
| `api.add_to_group_chat(uuid, uuid)` | `auth.uid x2`, `messaging.add_to_group_chat`, `kv:unauthenticated` |
| `api.admit_apple_token(uuid)` | `identity.admit_apple_token` |
| `api.admit_feedback(uuid, uuid, text, text, text, text, boolean, boolean, text, uuid[])` | `feedback.admit_feedback` |
| `api.apple_refresh_token(uuid)` | none |
| `api.approve_account(uuid, boolean)` | `identity.advance('approved')`, `identity.require_admin`, `kv:invalid`, `kv:invalid_transition`, `kv:not_found` |
| `api.block(uuid)` | `auth.uid x2`, `kv:unauthenticated` |
| `api.can_create_group()` | `auth.uid x2`, `groups.can_create_group`, `kv:unauthenticated` |
| `api.can_message(uuid)` | `auth.uid x2`, `messaging.can_message`, `kv:unauthenticated` |
| `api.cancel_deletion()` | `auth.uid`, `identity.cancel_deletion`, `kv:unauthenticated` |
| `api.cancel_event(uuid)` | `auth.uid x2`, `kv:unauthenticated` |
| `api.cancel_invite_code(bigint)` | `identity.require_admin`, `moderation.admit('moderate')`, `moderation.require('moderate')`, `kv:not_found` |
| `api.create_event(jsonb, uuid)` | `auth.uid`, `events.create_event`, `kernel.first_result('create_event')`, `kv:unauthenticated` |
| `api.create_group(text, text, uuid, text, text, uuid)` | `auth.uid`, `groups.create_group`, `kernel.first_result('create_group')`, `kv:unauthenticated` |
| `api.create_group_chat(uuid[], text)` | `auth.uid x2`, `messaging.create_group_chat`, `kv:unauthenticated` |
| `api.create_invite_codes(integer, integer, timestamp with time zone)` | `identity.require_admin`, `kv:invalid` |
| `api.create_post(uuid, text, text, uuid[], text, uuid, uuid)` | `auth.uid`, `content.create_post`, `kernel.first_result('create_post')`, `kv:unauthenticated` |
| `api.decide_claim(uuid, boolean, text)` | `actors.decide_claim`, `auth.uid x2`, `kv:unauthenticated` |
| `api.decide_join_request(uuid, boolean)` | `auth.uid x2`, `groups.decide_join_request`, `kv:unauthenticated` |
| `api.delete_comment(uuid)` | `auth.uid x2`, `content.delete_comment`, `kv:unauthenticated` |
| `api.delete_post(uuid)` | `auth.uid x2`, `content.delete_post`, `kv:unauthenticated` |
| `api.deliver_notifications(bigint)` | none |
| `api.drop_push_tokens(bigint)` | none |
| `api.due_purges()` | `identity.is_last_admin` |
| `api.edit_post(uuid, text, text)` | `auth.uid x2`, `content.edit_post`, `kv:unauthenticated` |
| `api.enroll_robots(uuid, uuid, uuid)` | `ops.enroll_robots` |
| `api.feedback_member_code()` | `auth.uid`, `feedback.feedback_member_code` |
| `api.feedback_quota()` | `auth.uid`, `feedback.feedback_quota` |
| `api.feedback_settings()` | none |
| `api.finish_suggestions()` | `auth.uid x2`, `kv:unauthenticated` |
| `api.follow(uuid)` | `auth.uid x2`, `graph.follow`, `kv:unauthenticated` |
| `api.follow_counts(uuid)` | `auth.uid x4`, `identity.require_participant`, `moderation.profile_hidden_from`, `kv:unauthenticated` |
| `api.followers(uuid, timestamp with time zone, uuid, integer)` | `auth.uid x5`, `identity.require_participant`, `moderation.profile_hidden_from x2`, `kv:unauthenticated` |
| `api.following(uuid, timestamp with time zone, uuid, integer)` | `auth.uid x5`, `identity.require_participant`, `moderation.profile_hidden_from x2`, `kv:unauthenticated` |
| `api.get_case(uuid)` | `auth.uid x2`, `moderation.get_case`, `moderation.is_waiting('subject_type', 'subject_id')`, `kv:unauthenticated` |
| `api.get_event(uuid)` | `auth.uid x3`, `identity.require_participant`, `kv:unauthenticated` |
| `api.get_gate()` | `auth.uid`, `identity.rules_accepted`, `kv:not_found`, `kv:unauthenticated` |
| `api.get_group(uuid)` | `auth.uid x2`, `kv:unauthenticated` |
| `api.get_invite_default_days()` | `identity.require_admin` |
| `api.get_message_policy()` | `auth.uid x2`, `kv:unauthenticated` |
| `api.get_my_roles()` | `auth.uid`, `kv:not_active` |
| `api.get_post(uuid)` | `auth.uid x4`, `content.get_post`, `kv:unauthenticated` |
| `api.get_preferences()` | `auth.uid x2`, `kv:unauthenticated` |
| `api.get_resource(uuid)` | `auth.uid x2`, `identity.require_participant`, `kv:not_found`, `kv:unauthenticated` |
| `api.get_revisions(uuid)` | `auth.uid x2`, `content.get_revisions`, `kv:unauthenticated` |
| `api.get_rules(text)` | `auth.uid`, `kv:forbidden`, `kv:invalid`, `kv:not_found`, `kv:unauthenticated` |
| `api.get_signup_mode()` | `identity.require_admin` |
| `api.get_subscribe_url()` | `auth.uid x2`, `identity.require_participant`, `kv:unauthenticated` |
| `api.get_suggestions()` | `auth.uid x2`, `kv:unauthenticated` |
| `api.get_timeline(text, uuid, text)` | `auth.uid x2`, `feed.get_timeline`, `kv:unauthenticated` |
| `api.give_back_sli_days(jsonb)` | none |
| `api.group_chat_max()` | `auth.uid x2`, `identity.require_participant`, `kv:unauthenticated` |
| `api.group_chat_people(uuid)` | `auth.uid x2`, `messaging.group_chat_people`, `kv:unauthenticated` |
| `api.group_members(uuid, timestamp with time zone, uuid, integer)` | `auth.uid x2`, `groups.group_members`, `kv:unauthenticated` |
| `api.group_view(uuid)` | `auth.uid x2`, `kv:unauthenticated` |
| `api.health_alerts()` | none |
| `api.health_checks()` | none |
| `api.health_pulse()` | none |
| `api.import_source(text, jsonb, text)` | `sources.record_import` |
| `api.job_finish(bigint, text, jsonb, text)` | none |
| `api.job_start(text)` | none |
| `api.join(uuid)` | `auth.uid x2`, `groups.join`, `kv:unauthenticated` |
| `api.leave(uuid)` | `auth.uid x2`, `groups.leave`, `kv:unauthenticated` |
| `api.leave_conversation(uuid)` | `auth.uid x2`, `messaging.leave_conversation`, `kv:unauthenticated` |
| `api.list_actions(jsonb, text)` | `auth.uid x2`, `moderation.list_actions`, `kv:unauthenticated` |
| `api.list_article_sections()` | `auth.uid x2`, `identity.require_participant`, `kv:unauthenticated` |
| `api.list_articles(text, text)` | `auth.uid x2`, `identity.require_participant`, `kv:unauthenticated` |
| `api.list_claims(text)` | `actors.list_claims`, `auth.uid x2`, `kv:unauthenticated` |
| `api.list_comments(uuid, timestamp with time zone, uuid, integer)` | `auth.uid x3`, `content.list_comments`, `kv:unauthenticated` |
| `api.list_conversations(timestamp with time zone, uuid)` | `auth.uid x2`, `kv:unauthenticated` |
| `api.list_events(text, uuid, text)` | `auth.uid x3`, `identity.require_participant`, `kv:invalid x3`, `kv:unauthenticated` |
| `api.list_invite_codes(bigint)` | `identity.require_admin` |
| `api.list_invite_uses(bigint)` | `identity.require_admin` |
| `api.list_join_requests(uuid)` | `auth.uid x2`, `kv:unauthenticated` |
| `api.list_learning_resources(text, text)` | `auth.uid x2`, `identity.require_participant`, `kv:unauthenticated` |
| `api.list_messages(uuid, timestamp with time zone, uuid)` | `auth.uid x2`, `messaging.list_messages`, `kv:unauthenticated` |
| `api.list_notifications(timestamp with time zone, uuid)` | `auth.uid x2`, `kv:unauthenticated` |
| `api.list_organizations(text, text, text)` | `auth.uid x2`, `kv:unauthenticated` |
| `api.list_pending_accounts()` | `identity.require_admin` |
| `api.list_people(text, text, boolean, text)` | `auth.uid x2`, `kv:unauthenticated` |
| `api.list_queue(text, uuid, text)` | `auth.uid x2`, `moderation.list_queue`, `kv:unauthenticated` |
| `api.list_sign_in_methods()` | none |
| `api.list_staff(text)` | `identity.is_robot`, `identity.require_admin`, `identity.require_participant`, `kv:invalid` |
| `api.list_word_filter()` | `auth.uid x2`, `moderation.list_word_filter`, `kv:unauthenticated` |
| `api.mark_alerts(jsonb)` | none |
| `api.mark_read(uuid, uuid)` | `auth.uid x2`, `messaging.mark_read`, `kv:unauthenticated` |
| `api.mark_seen(uuid)` | `auth.uid x2`, `notifications.mark_seen`, `kv:unauthenticated` |
| `api.media_forget(uuid[])` | none |
| `api.media_orphans(integer)` | none |
| `api.media_unrecognised_uploads()` | none |
| `api.media_unregistered_uploads(integer)` | none |
| `api.mute(uuid)` | `auth.uid x2`, `sources.is_source_page`, `kv:invalid`, `kv:unauthenticated` |
| `api.my_blocked()` | `auth.uid x3`, `graph.my_blocked`, `moderation.profile_hidden_from`, `kv:unauthenticated` |
| `api.my_muted(timestamp with time zone, uuid, integer)` | `auth.uid x3`, `moderation.profile_hidden_from`, `kv:unauthenticated` |
| `api.next_feedback_erasures()` | none |
| `api.open_direct(uuid)` | `auth.uid x2`, `kv:unauthenticated` |
| `api.outbox_claim(integer)` | none |
| `api.outbox_delivered(bigint[])` | none |
| `api.outbox_failed(bigint, text)` | none |
| `api.outbox_release(bigint[])` | none |
| `api.outbox_status()` | none |
| `api.photo_backup_claim(text, integer)` | none |
| `api.photo_backup_copied(jsonb, boolean)` | none |
| `api.photo_backup_expired(integer)` | none |
| `api.photo_backup_forget(jsonb)` | none |
| `api.photo_backup_state()` | none |
| `api.photo_backup_store_ok(text)` | none |
| `api.photo_backup_unchecked(integer)` | none |
| `api.postable_groups()` | `auth.uid x2`, `kv:unauthenticated` |
| `api.publish_rules(text, text, text)` | `auth.uid x2`, `moderation.publish_rules`, `kv:unauthenticated` |
| `api.purge_account(uuid)` | none |
| `api.push_claim()` | none |
| `api.push_done(jsonb)` | none |
| `api.push_receipts_due()` | none |
| `api.react(text, uuid, text)` | `auth.uid x2`, `content.react`, `kv:unauthenticated` |
| `api.record_feedback_erasure(bigint, text, text)` | `feedback.record_feedback_erasure` |
| `api.record_feedback_issue(uuid, integer)` | `feedback.record_feedback_issue` |
| `api.record_receipts(jsonb)` | none |
| `api.record_screening(text, uuid, text, jsonb)` | none |
| `api.redeem_invite(text)` | `auth.uid`, `identity.advance('invite_redeemed')`, `kv:invalid_transition`, `kv:not_found`, `kv:unauthenticated` |
| `api.register_media(uuid, text, integer, integer, integer)` | `auth.uid`, `media.register_media`, `kv:unauthenticated` |
| `api.register_push_token(text, text)` | `auth.uid x2`, `kv:unauthenticated` |
| `api.relationship(uuid)` | `auth.uid x2`, `sources.is_source_page`, `kv:unauthenticated` |
| `api.remove_member(uuid, uuid)` | `auth.uid x2`, `groups.remove_member`, `kv:unauthenticated` |
| `api.remove_push_token(text)` | `auth.uid x2`, `kv:unauthenticated` |
| `api.report(text, uuid, text, text)` | `auth.uid x2`, `moderation.report`, `kv:unauthenticated` |
| `api.request_deletion()` | `auth.uid`, `identity.request_deletion`, `kv:unauthenticated` |
| `api.request_link_preview(text)` | `auth.uid x2`, `content.request_link_preview`, `kv:unauthenticated` |
| `api.robots()` | none |
| `api.robots_tidy()` | none |
| `api.save_link_preview(text, text, text, text)` | none |
| `api.save_ui_language(text)` | `auth.uid`, `kv:forbidden`, `kv:invalid`, `kv:not_found`, `kv:unauthenticated` |
| `api.screening_backlog(integer, integer)` | none |
| `api.screening_subject(text, uuid)` | none |
| `api.screening_timeout_ms()` | none |
| `api.search_groups(text, text, uuid, integer)` | `auth.uid x2`, `kv:unauthenticated` |
| `api.search_resources(text, text, text, text)` | `auth.uid x2`, `identity.require_participant`, `kv:unauthenticated` |
| `api.send(uuid, text, uuid)` | `auth.uid`, `kernel.first_result('send')`, `messaging.send`, `kv:unauthenticated` |
| `api.set_going(uuid, boolean)` | `auth.uid x2`, `events.set_going`, `kv:unauthenticated` |
| `api.set_group_photo(uuid, uuid)` | `auth.uid x2`, `kv:unauthenticated` |
| `api.set_message_policy(text)` | `auth.uid x2`, `kv:unauthenticated` |
| `api.set_organizer(uuid, uuid, boolean)` | `auth.uid x2`, `groups.set_organizer`, `kv:unauthenticated` |
| `api.set_preference(text, boolean)` | `auth.uid x2`, `kv:unauthenticated` |
| `api.set_role(uuid, text, boolean)` | `auth.uid x2`, `moderation.set_role`, `kv:unauthenticated` |
| `api.set_signup_mode(text)` | `identity.require_admin`, `kv:invalid` |
| `api.set_suggestions(jsonb)` | `auth.uid x2`, `feed.set_suggestions`, `kv:unauthenticated` |
| `api.sli_report(integer, date)` | none |
| `api.store_apple_token(uuid, text)` | `identity.store_apple_token` |
| `api.submit_age_check(integer, integer, text)` | `auth.uid`, `identity.advance('age_adult', 'age_minor')`, `kv:invalid x2`, `kv:unauthenticated` |
| `api.submit_claim(uuid, text, uuid[])` | `actors.submit_claim`, `auth.uid x2`, `kv:unauthenticated` |
| `api.suggestions_due()` | `auth.uid x2`, `kv:unauthenticated` |
| `api.sync_events(text, jsonb, text)` | `sources.record_events` |
| `api.sync_feed(uuid, jsonb, text, text, text, boolean)` | `sources.record_feed_sync` |
| `api.sync_source(text, jsonb, text)` | `sources.record_sync` |
| `api.take_sli_days()` | none |
| `api.touch_active_day()` | `auth.uid`, `kv:forbidden`, `kv:not_found`, `kv:unauthenticated` |
| `api.unblock(uuid)` | `auth.uid x2`, `kv:unauthenticated` |
| `api.undo_action(bigint, text)` | `auth.uid x2`, `moderation.undo_action`, `kv:unauthenticated` |
| `api.unfollow(uuid)` | `auth.uid x2`, `kv:unauthenticated` |
| `api.unmute(uuid)` | `auth.uid x2`, `kv:unauthenticated` |
| `api.update_event(uuid, jsonb)` | `auth.uid x2`, `events.update_event`, `kv:unauthenticated` |
| `api.update_my_profile(jsonb)` | `actors.update_my_profile`, `auth.uid x2`, `kv:unauthenticated` |
| `api.update_page(uuid, jsonb)` | `actors.update_page`, `auth.uid x2`, `kv:unauthenticated` |
| `api.update_word_filter(jsonb)` | `auth.uid x2`, `moderation.update_word_filter`, `kv:unauthenticated` |
| `api.weekly_report(date)` | none |
| `content.add_comment(uuid, uuid, uuid, text)` | `actors.actor_of`, `actors.can_act_as`, `content.target_open_to('post')`, `graph.hidden_between x2`, `moderation.admit('comment')`, `moderation.require`, `kv:forbidden`, `kv:invalid x2`, `kv:not_found` |
| `content.author_card(uuid, uuid)` | `moderation.is_hidden('profile')` |
| `content.comment_held(uuid)` | none |
| `content.comment_owner(uuid)` | none |
| `content.comment_scope(uuid)` | none |
| `content.comment_screened(uuid, text, boolean)` | none |
| `content.comment_screening_text(uuid)` | none |
| `content.comment_set_hidden(uuid, boolean)` | none |
| `content.comment_snapshot(uuid)` | `auth.uid x2`, `content.comment_visible_to` |
| `content.comment_visible_to(uuid, content.comments)` | `actors.actor_of`, `content.visible_to`, `graph.hidden_between`, `groups.sees_past_block`, `moderation.is_hidden('comment')`, `moderation.is_hidden('profile')` |
| `content.create_post(uuid, uuid, text, text, uuid[], text, uuid)` | `actors.can_act_as`, `groups.can_post`, `moderation.admit('post')`, `moderation.require`, `kv:forbidden`, `kv:invalid x2`, `kv:too_many_photos` |
| `content.delete_comment(uuid, uuid)` | `identity.require_for_safety`, `kv:not_found` |
| `content.delete_post(uuid, uuid)` | `identity.require_for_safety`, `kv:invalid`, `kv:not_found` |
| `content.edit_post(uuid, uuid, text, text)` | `actors.can_act_as`, `content.visible_to`, `groups.can_post`, `identity.require_participant`, `moderation.admit('post', '')`, `moderation.require`, `kv:forbidden`, `kv:invalid x3`, `kv:not_found` |
| `content.get_post(uuid, uuid)` | `auth.uid`, `content.visible_to`, `identity.require_participant`, `kv:forbidden` |
| `content.get_revisions(uuid, uuid)` | `auth.uid`, `identity.is_robot`, `identity.require_participant`, `moderation.global_authority`, `kv:forbidden x2`, `kv:not_found` |
| `content.is_link(text)` | none |
| `content.link_title(text)` | none |
| `content.list_comments(uuid, uuid, timestamp with time zone, uuid, integer)` | `auth.uid`, `content.comment_visible_to`, `identity.require_participant`, `kv:forbidden`, `kv:invalid`, `kv:not_found` |
| `content.open_hold_case()` | none |
| `content.plain_link(text)` | none |
| `content.plain_text(text, integer)` | none |
| `content.post_counts(uuid, uuid)` | `content.visible_comment_count` |
| `content.post_evidence(content.posts)` | none |
| `content.post_held(uuid)` | none |
| `content.post_owner(uuid)` | none |
| `content.post_photo_visible(uuid)` | `auth.uid`, `content.visible_to` |
| `content.post_scope(uuid)` | none |
| `content.post_screened(uuid, text, boolean)` | none |
| `content.post_screening_text(uuid)` | none |
| `content.post_set_hidden(uuid, boolean)` | none |
| `content.post_snapshot(uuid)` | `auth.uid x2`, `content.visible_to` |
| `content.publish_member_subject_post(uuid, uuid, text, uuid, jsonb, uuid, text, text)` | none |
| `content.publish_subject_post(uuid, text, uuid, jsonb, text, boolean)` | `kv:invalid x2` |
| `content.purge_account(uuid)` | `actors.actor_of` |
| `content.react(uuid, text, uuid, text)` | `content.target_open_to`, `graph.me`, `moderation.admit('reaction')`, `moderation.require('reaction')`, `kv:invalid`, `kv:not_found` |
| `content.reaction_summary(uuid, text, uuid)` | `actors.actor_of x3`, `graph.hidden_between`, `moderation.is_hidden('profile')` |
| `content.refresh_subject_preview(uuid, text, uuid, jsonb)` | none |
| `content.release_comment(uuid)` | `actors.actor_of x2`, `graph.any_block_between x2`, `graph.hidden_between x2` |
| `content.release_post(uuid)` | none |
| `content.request_link_preview(uuid, text)` | `auth.uid`, `content.is_link`, `identity.require_participant`, `moderation.admit('unfurl')`, `moderation.require('unfurl')`, `kv:forbidden`, `kv:invalid` |
| `content.revise_subject_post(uuid, jsonb, boolean, text)` | none |
| `content.save_link_preview(text, text, text, text)` | `content.is_link x2`, `kv:invalid` |
| `content.screening_backlog(interval, integer)` | none |
| `content.shareable(uuid)` | none |
| `content.switch_subject_in_feed(uuid, text, uuid, boolean)` | none |
| `content.switch_subject_language(uuid, text, uuid, text)` | none |
| `content.target_open_to(uuid, text, uuid)` | `content.comment_visible_to`, `content.visible_to` |
| `content.url_hash(text)` | none |
| `content.visible_comment_count(uuid, uuid)` | `actors.actor_of`, `content.visible_to`, `graph.hidden_between`, `groups.sees_past_block`, `moderation.is_hidden('profile')` |
| `content.visible_to(uuid, content.posts)` | `actors.actor_of`, `graph.hidden_between`, `groups.can_view`, `groups.sees_past_block`, `identity.can_participate`, `moderation.is_hidden('post')` |
| `events.can_manage(uuid, events.events)` | `actors.can_act_as` |
| `events.cancel_event(uuid, uuid)` | `events.managed`, `moderation.admit('event')`, `moderation.require('event')`, `kv:invalid` |
| `events.check_times()` | `kv:invalid` |
| `events.create_event(uuid, jsonb)` | `actors.actor_of`, `actors.can_act_as`, `events.require_under_limit`, `groups.can_post`, `moderation.admit('event', '\n', 'title', 'description', 'place')`, `kv:forbidden`, `kv:invalid x2` |
| `events.ends(timestamp with time zone, timestamp with time zone)` | none |
| `events.event_rows(uuid, uuid[])` | `actors.actor_of`, `events.can_manage` |
| `events.fields(jsonb)` | `kv:invalid` |
| `events.going_accounts(uuid)` | none |
| `events.hold_reason(uuid, moderation.admission)` | `moderation.require` |
| `events.managed(uuid, uuid)` | `content.visible_to`, `events.can_manage`, `kv:forbidden`, `kv:not_found x2` |
| `events.parse_time(text, text)` | `kv:invalid x3` |
| `events.preview(events.events)` | none |
| `events.purge_account(uuid)` | `actors.actor_of` |
| `events.released(uuid)` | none |
| `events.removable(uuid)` | none |
| `events.require_under_limit(uuid)` | `kv:rate_limited` |
| `events.review_text(uuid)` | none |
| `events.scan_reminders()` | none |
| `events.screening_text(uuid)` | none |
| `events.set_going(uuid, uuid, boolean)` | `actors.actor_of`, `actors.hidden_robot`, `auth.uid`, `moderation.admit('event')`, `moderation.require('event')`, `kv:invalid x2`, `kv:not_found` |
| `events.update_event(uuid, uuid, jsonb)` | `events.managed`, `groups.can_post`, `moderation.admit('event', '\n', 'title', 'description', 'place')`, `kv:forbidden`, `kv:invalid x4` |
| `events.upsert_external(text, text, uuid, jsonb, text, boolean)` | `kv:invalid x2` |
| `feed.actor_posts(uuid, timestamp with time zone, uuid, integer)` | none |
| `feed.decode_cursor(text)` | `kv:invalid x3` |
| `feed.encode_cursor(timestamp with time zone, uuid)` | none |
| `feed.everyone(timestamp with time zone, uuid, integer, integer)` | `groups.is_public` |
| `feed.finish_suggestions(uuid)` | `actors.actor_of`, `moderation.admit('suggestions')`, `moderation.require('suggestions')` |
| `feed.following(uuid[], uuid[], uuid, timestamp with time zone, uuid, integer)` | `graph.hidden_between`, `groups.is_public` |
| `feed.get_suggestions(uuid)` | `actors.actor_of`, `graph.follows`, `graph.hidden_between`, `identity.require_participant`, `moderation.is_hidden('profile')` |
| `feed.get_timeline(uuid, text, uuid, text)` | `actors.actor_of x2`, `auth.uid`, `graph.blocked_between`, `graph.sees_past_block`, `groups.can_view`, `groups.member_group_ids`, `identity.require_participant`, `kv:forbidden`, `kv:invalid`, `kv:not_found x2`, `kv:private_group` |
| `feed.group_posts(uuid, timestamp with time zone, uuid, integer)` | none |
| `feed.purge_account(uuid)` | none |
| `feed.set_suggestions(uuid, jsonb)` | `groups.is_robots`, `identity.has_role('admin')`, `moderation.admit('suggestions')`, `moderation.require('suggestions')`, `kv:forbidden`, `kv:invalid x4`, `kv:not_found x2` |
| `feed.suggestions_due(uuid)` | `identity.require_participant` |
| `feedback.admit_feedback(uuid, uuid, text, text, text, text, boolean, boolean, text, uuid[])` | `feedback.member_code_for x2`, `kv:busy`, `kv:feedback_off`, `kv:forbidden x3`, `kv:invalid x2`, `kv:not_found x2`, `kv:rate_limited x4` |
| `feedback.answer(feedback.submissions, boolean)` | none |
| `feedback.contact_for(text)` | none |
| `feedback.erase_tick()` | none |
| `feedback.feedback_member_code(uuid)` | `feedback.member_code_for`, `kv:forbidden`, `kv:unauthenticated` |
| `feedback.feedback_quota(uuid)` | `kv:forbidden`, `kv:unauthenticated` |
| `feedback.flag(jsonb, boolean)` | none |
| `feedback.member_code_for(uuid)` | `kv:conflict`, `kv:not_found` |
| `feedback.midnight(integer)` | none |
| `feedback.new_member_code()` | none |
| `feedback.new_reference()` | none |
| `feedback.next_feedback_erasures()` | none |
| `feedback.prune_tick()` | none |
| `feedback.purge_account(uuid)` | none |
| `feedback.queue_item_erasure()` | none |
| `feedback.queue_link_erasure()` | none |
| `feedback.record_feedback_erasure(bigint, text, text)` | `kv:invalid`, `kv:not_found` |
| `feedback.record_feedback_issue(uuid, integer)` | `kv:invalid`, `kv:not_found` |
| `feedback.screenshots_for(text)` | none |
| `feedback.signing_up(identity.accounts)` | none |
| `graph.any_block_between(uuid, uuid)` | none |
| `graph.block(uuid, uuid)` | `graph.me_for_safety`, `graph.require_known_other` |
| `graph.blocked_between(uuid, uuid)` | `actors.hidden_robot x2`, `graph.may_ask_about x2` |
| `graph.follow(uuid, uuid)` | `graph.blocked_between`, `graph.follows`, `graph.me`, `graph.require_other`, `moderation.admit('follow')`, `moderation.require('follow')`, `kv:not_found` |
| `graph.follow_counts(uuid, uuid)` | `graph.blocked_between`, `graph.hidden_between x2`, `graph.me`, `graph.sees_past_block` |
| `graph.followee_ids(uuid)` | `actors.actor_of`, `auth.uid x2` |
| `graph.follows(uuid, uuid)` | none |
| `graph.hidden_between(uuid, uuid)` | `actors.hidden_robot`, `graph.may_ask_about` |
| `graph.hides(uuid, uuid)` | `actors.hidden_robot` |
| `graph.list_follows(uuid, uuid, text, timestamp with time zone, uuid, integer)` | `graph.blocked_between`, `graph.hidden_between`, `graph.me`, `graph.sees_past_block`, `kv:invalid` |
| `graph.may_ask_about(uuid)` | `actors.can_act_as`, `auth.uid x2` |
| `graph.me(uuid)` | `actors.actor_of`, `identity.require_participant`, `kv:not_found` |
| `graph.me_for_safety(uuid)` | `actors.actor_of`, `identity.require_for_safety`, `kv:not_found` |
| `graph.mute(uuid, uuid)` | `graph.me_for_safety`, `graph.require_known_other` |
| `graph.my_blocked(uuid)` | `graph.me` |
| `graph.my_muted(uuid, timestamp with time zone, uuid, integer)` | `graph.me`, `kv:invalid` |
| `graph.purge_account(uuid)` | `actors.actor_of` |
| `graph.relationship(uuid, uuid)` | `graph.follows x2`, `graph.me` |
| `graph.require_known_other(uuid, uuid)` | `actors.hidden_robot`, `kv:invalid`, `kv:not_found` |
| `graph.require_other(uuid, uuid)` | `kv:invalid`, `kv:not_found` |
| `graph.sees_past_block(uuid, uuid)` | `actors.actor_of`, `auth.uid x2`, `graph.hides`, `identity.can_participate`, `identity.has_role('admin')`, `identity.has_role('moderator')` |
| `graph.unblock(uuid, uuid)` | `graph.me_for_safety` |
| `graph.unfollow(uuid, uuid)` | `graph.me_for_safety` |
| `graph.unmute(uuid, uuid)` | `graph.me_for_safety` |
| `groups.actor_groups(uuid, uuid)` | `graph.blocked_between`, `graph.sees_past_block`, `groups.me`, `moderation.is_hidden('profile')` |
| `groups.avatar_visible(uuid)` | `actors.actor_of`, `actors.hidden_robot`, `auth.uid x2`, `graph.blocked_between`, `graph.hides`, `graph.sees_past_block`, `moderation.is_hidden('profile')` |
| `groups.bootstrap_owner(uuid)` | `actors.actor_of`, `identity.has_role('admin')`, `kv:forbidden` |
| `groups.can_create_group(uuid)` | `groups.me`, `identity.has_role('admin')` |
| `groups.can_post(uuid, uuid)` | `groups.may_ask_about`, `identity.can_participate` |
| `groups.can_view(uuid, uuid)` | `actors.actor_of`, `groups.may_ask_about` |
| `groups.create_group(uuid, text, text, uuid, text, text)` | `groups.can_create_group`, `groups.me`, `identity.is_robot`, `moderation.admit('group', '\n')`, `moderation.require('group', '\n')`, `kv:%`, `kv:forbidden`, `kv:invalid x2` |
| `groups.decide_join_request(uuid, uuid, boolean)` | `groups.me`, `groups.require_organizer`, `moderation.admit('manage_group')`, `moderation.require('manage_group')`, `kv:already_decided`, `kv:invalid`, `kv:not_found x2` |
| `groups.get_group(uuid, uuid)` | `groups.can_post`, `groups.hidden_from`, `groups.me` |
| `groups.group_members(uuid, uuid, timestamp with time zone, uuid, integer)` | `graph.hidden_between`, `groups.me`, `groups.sees_past_block`, `moderation.is_hidden('profile')`, `kv:forbidden`, `kv:invalid`, `kv:not_found` |
| `groups.group_view(uuid, uuid)` | `groups.can_post`, `groups.can_view`, `groups.hidden_from`, `groups.me`, `groups.was_removed` |
| `groups.hidden_from(uuid, uuid)` | `groups.is_robots` |
| `groups.is_organizer(uuid, uuid)` | `groups.may_ask_about` |
| `groups.is_owner(uuid, uuid)` | none |
| `groups.is_public(uuid)` | none |
| `groups.is_robots(uuid)` | none |
| `groups.join(uuid, uuid)` | `groups.is_robots`, `groups.me`, `groups.was_removed`, `identity.is_robot`, `moderation.admit('join_group')`, `moderation.require('join_group')`, `kv:not_found` |
| `groups.leave(uuid, uuid)` | `graph.me_for_safety`, `kv:owner_must_hand_over` |
| `groups.list_join_requests(uuid, uuid)` | `groups.me`, `groups.require_organizer`, `moderation.is_hidden('profile')` |
| `groups.lock_member(uuid, uuid)` | `kv:not_found`, `kv:owner_role_fixed` |
| `groups.mark_robot_scope()` | none |
| `groups.may_ask_about(uuid)` | `auth.uid x2` |
| `groups.me(uuid)` | `actors.actor_of`, `identity.require_participant`, `kv:not_found` |
| `groups.member_count(uuid)` | none |
| `groups.member_group_ids(uuid)` | `actors.actor_of`, `groups.may_ask_about` |
| `groups.photo_visible(uuid)` | `auth.uid` |
| `groups.postable_groups(uuid)` | `groups.can_post`, `groups.me` |
| `groups.purge_account(uuid)` | `actors.actor_of` |
| `groups.remove_member(uuid, uuid, uuid)` | `groups.is_owner`, `groups.lock_member`, `groups.me`, `groups.require_organizer`, `moderation.admit('manage_group')`, `moderation.require('manage_group')`, `kv:forbidden`, `kv:invalid` |
| `groups.require_organizer(uuid, uuid)` | `groups.is_organizer`, `kv:forbidden` |
| `groups.search_groups(uuid, text, text, uuid, integer)` | `groups.hidden_from`, `groups.me`, `kv:invalid` |
| `groups.seed_group_ids()` | none |
| `groups.sees_past_block(uuid, uuid, uuid)` | `actors.actor_of`, `graph.hides`, `graph.sees_past_block`, `groups.is_organizer`, `identity.can_participate` |
| `groups.set_group_photo(uuid, uuid, uuid)` | `groups.me`, `groups.require_organizer`, `moderation.admit('manage_group')`, `moderation.require('manage_group')`, `kv:invalid` |
| `groups.set_organizer(uuid, uuid, uuid, boolean)` | `groups.is_owner`, `groups.lock_member`, `groups.me`, `groups.require_organizer`, `moderation.admit('manage_group')`, `moderation.require('manage_group')`, `kv:forbidden`, `kv:invalid x2` |
| `groups.was_removed(uuid, uuid)` | none |
| `identity.active_days(uuid)` | none |
| `identity.admit_apple_token(uuid)` | `kv:not_found` |
| `identity.advance(uuid, text)` | `identity.rules_accepted`, `kv:invalid`, `kv:invalid_transition`, `kv:not_found`, `kv:rules_not_accepted` |
| `identity.apple_refresh_token(uuid)` | none |
| `identity.apple_token_gone()` | none |
| `identity.bootstrap_invite_codes(integer, integer)` | `kv:invalid` |
| `identity.can_participate(uuid)` | `identity.participation_problem` |
| `identity.cancel_deletion(uuid)` | `identity.advance('cancel_deletion')`, `identity.is_last_admin`, `kv:invalid_transition`, `kv:rate_limited` |
| `identity.change_role(uuid, uuid, text, boolean)` | `identity.has_role('admin') x2`, `kv:forbidden`, `kv:invalid x2`, `kv:last_admin`, `kv:not_found` |
| `identity.cleanup_pending()` | `identity.advance('request_deletion')` |
| `identity.config_text(text, text)` | none |
| `identity.current_rules_version()` | none |
| `identity.end_sessions(uuid)` | none |
| `identity.grant_first_admin(text)` | `kv:admin_exists`, `kv:invalid`, `kv:not_active`, `kv:not_found` |
| `identity.guard_access_state()` | `kv:invalid_transition x2` |
| `identity.has_role(uuid, text)` | none |
| `identity.invite_hash(text)` | none |
| `identity.is_last_admin(uuid)` | `identity.has_role('admin')` |
| `identity.is_robot(uuid)` | none |
| `identity.keep_password_empty()` | none |
| `identity.on_auth_user_created()` | none |
| `identity.participation_problem(uuid)` | `identity.rules_accepted` |
| `identity.purge_account(uuid)` | none |
| `identity.purge_apple_token(uuid)` | none |
| `identity.purge_apple_token_attempts(uuid)` | none |
| `identity.purge_tick()` | none |
| `identity.request_deletion(uuid)` | `identity.advance('request_deletion')`, `identity.is_last_admin`, `kv:invalid_transition`, `kv:last_admin` |
| `identity.require_admin()` | `auth.uid`, `identity.has_role('admin')`, `kv:forbidden`, `kv:not_active`, `kv:unauthenticated` |
| `identity.require_for_safety(uuid)` | `identity.require_participant` |
| `identity.require_participant(uuid)` | `identity.participation_problem`, `kv:%` |
| `identity.require_purge_due(uuid)` | `identity.is_last_admin`, `kv:last_admin`, `kv:not_due` |
| `identity.rules_accepted(uuid)` | none |
| `identity.store_apple_token(uuid, text)` | `kv:invalid`, `kv:not_found` |
| `identity.store_rules_version(uuid, text, text, text)` | `kv:invalid` |
| `identity.suspend(uuid)` | `identity.advance('suspend')` |
| `identity.vault_on()` | none |
| `kernel.claim_events(integer)` | none |
| `kernel.config(text)` | none |
| `kernel.config_int(text, integer)` | none |
| `kernel.dispatch_tick()` | none |
| `kernel.emit(text, jsonb)` | none |
| `kernel.finish_job(bigint, text, jsonb, text)` | none |
| `kernel.first_result(uuid, text, uuid, jsonb)` | `kv:repeat_differs` |
| `kernel.forget(uuid)` | none |
| `kernel.guard_config()` | `kv:invalid x2` |
| `kernel.keep_result(uuid, text, uuid, jsonb)` | none |
| `kernel.mark_delivered(bigint[])` | none |
| `kernel.mark_failed(bigint, text)` | none |
| `kernel.normalize(text)` | none |
| `kernel.outbox_status()` | none |
| `kernel.prune_events()` | none |
| `kernel.prune_request_keys()` | none |
| `kernel.purge_account(uuid)` | `kv:invalid` |
| `kernel.release_events(bigint[])` | none |
| `kernel.start_job(text)` | none |
| `library.clean_languages(text[])` | `kv:invalid` |
| `library.decode_cursor(text)` | `kv:invalid x3` |
| `library.encode_cursor(text, uuid)` | none |
| `library.search(text, text, text, text)` | `kv:invalid x2` |
| `library.upsert_resource(text, text, text, text, text, text, boolean, text, text, text[])` | `kv:invalid x2`, `kv:not_found` |
| `media.backup_claim(text, integer)` | none |
| `media.backup_copied(jsonb, boolean)` | none |
| `media.backup_expired(integer)` | none |
| `media.backup_forget(jsonb)` | none |
| `media.backup_state()` | none |
| `media.backup_store_ok(text)` | none |
| `media.backup_tick(boolean)` | none |
| `media.backup_unchecked(integer)` | none |
| `media.cleanup_tick()` | none |
| `media.forget(uuid[])` | none |
| `media.orphans(integer)` | none |
| `media.purge_account(uuid)` | none |
| `media.referrer_columns()` | `kv:invalid` |
| `media.register_media(uuid, uuid, text, integer, integer, integer)` | `identity.require_participant`, `moderation.admit('feedback', 'feedback', 'photo')`, `moderation.require('feedback', 'feedback', 'photo')`, `kv:conflict`, `kv:invalid x2`, `kv:not_found` |
| `media.unrecognised_uploads()` | none |
| `media.unregistered_uploads(integer)` | none |
| `messaging.add_to_group_chat(uuid, uuid, uuid)` | `actors.actor_of`, `messaging.is_participant x2`, `messaging.refusal`, `messaging.require_room`, `moderation.admit('message')`, `moderation.require('message')`, `kv:%`, `kv:conversation_closed`, `kv:forbidden`, `kv:not_accepting_messages`, `kv:not_found` |
| `messaging.avatar_visible(uuid)` | `actors.actor_of`, `auth.uid`, `moderation.is_hidden('profile')` |
| `messaging.broadcast_message()` | none |
| `messaging.can_message(uuid, uuid)` | `graph.me`, `messaging.refusal` |
| `messaging.channel_events(messaging.messages)` | `graph.blocked_between`, `identity.can_participate`, `messaging.visible_to` |
| `messaging.create_group_chat(uuid, uuid[], text)` | `actors.actor_of`, `messaging.refusal`, `messaging.require_room`, `moderation.admit('message')`, `moderation.require('message')`, `kv:%`, `kv:blocked_term`, `kv:invalid` |
| `messaging.direct_between(uuid, uuid)` | none |
| `messaging.ensure_realtime_policy()` | `messaging.may_join` |
| `messaging.get_message_policy(uuid)` | `graph.me` |
| `messaging.group_chat_max()` | none |
| `messaging.group_chat_people(uuid, uuid)` | `graph.blocked_between`, `graph.me`, `messaging.is_participant`, `moderation.is_hidden('profile')`, `kv:invalid`, `kv:not_found` |
| `messaging.is_participant(uuid, uuid)` | none |
| `messaging.leave_conversation(uuid, uuid)` | `actors.actor_of`, `messaging.is_participant`, `kv:invalid`, `kv:not_found` |
| `messaging.list_conversations(uuid, timestamp with time zone, uuid)` | `graph.me`, `messaging.visible_to x2`, `moderation.is_hidden('profile') x2`, `kv:invalid` |
| `messaging.list_messages(uuid, uuid, timestamp with time zone, uuid)` | `graph.me`, `messaging.is_participant`, `messaging.visible_to`, `kv:invalid`, `kv:not_found` |
| `messaging.mark_read(uuid, uuid, uuid)` | `graph.me`, `messaging.is_participant`, `messaging.visible_to`, `kv:not_found` |
| `messaging.may_join(text)` | `auth.uid`, `identity.can_participate` |
| `messaging.may_send(uuid, uuid, uuid, moderation.admission)` | `messaging.refusal`, `moderation.require`, `kv:%` |
| `messaging.message_owner(uuid)` | none |
| `messaging.message_snapshot(uuid)` | `actors.actor_of`, `auth.uid x3`, `messaging.is_participant`, `messaging.visible_to x2` |
| `messaging.open_direct(uuid, uuid)` | `actors.actor_of`, `messaging.may_send('message')`, `moderation.admit('message')` |
| `messaging.policy_of(uuid)` | none |
| `messaging.purge_account(uuid)` | `actors.actor_of` |
| `messaging.refusal(uuid, uuid, uuid)` | `graph.blocked_between`, `graph.follows`, `moderation.is_hidden('profile') x2` |
| `messaging.require_room(integer)` | `kv:group_chat_too_large` |
| `messaging.send(uuid, uuid, text)` | `actors.actor_of`, `graph.blocked_between`, `messaging.is_participant`, `messaging.may_send('message')`, `moderation.admit('message') x2`, `moderation.require('message')`, `kv:conversation_closed`, `kv:invalid x2`, `kv:messages_off` |
| `messaging.set_message_policy(uuid, text)` | `graph.me`, `moderation.admit('profile')`, `moderation.require('profile')`, `kv:invalid` |
| `messaging.visible_to(uuid, messaging.messages)` | `graph.blocked_between`, `moderation.is_hidden('message')`, `moderation.is_hidden('profile')` |
| `moderation.about_robot(text, uuid, uuid)` | `identity.is_robot` |
| `moderation.act(uuid, jsonb, text, text, timestamp with time zone)` | `identity.has_role('admin') x3`, `identity.is_robot`, `identity.require_participant`, `moderation.admit('moderate')`, `moderation.global_authority`, `moderation.has_authority`, `moderation.is_own_subject`, `moderation.is_waiting`, `moderation.require('moderate')`, `kv:already_decided`, `kv:conflict`, `kv:forbidden x6`, `kv:invalid x6`, `kv:not_found x3` |
| `moderation.actions_append_only()` | `kv:append_only` |
| `moderation.actions_subject_account()` | none |
| `moderation.admit(text, text)` | `auth.uid`, `identity.participation_problem`, `kv:invalid` |
| `moderation.apply_screening(text, uuid, text)` | `moderation.is_hidden` |
| `moderation.bootstrap_admin(text)` | `actors.actor_of`, `identity.grant_first_admin` |
| `moderation.check_seen(uuid, jsonb)` | `moderation.has_authority`, `kv:conflict x2`, `kv:invalid` |
| `moderation.community_owner(uuid)` | none |
| `moderation.community_scope(uuid)` | none |
| `moderation.community_set_hidden(uuid, boolean)` | `kv:invalid` |
| `moderation.community_snapshot(uuid)` | none |
| `moderation.end_suspensions()` | `identity.advance('reinstate')` |
| `moderation.evidence_account()` | none |
| `moderation.expire_evidence()` | none |
| `moderation.filter_match(text)` | none |
| `moderation.forget_subjects(text, uuid[])` | none |
| `moderation.get_case(uuid, uuid)` | `actors.actor_of x2`, `identity.require_participant`, `moderation.global_authority`, `moderation.may_open_case`, `kv:forbidden`, `kv:not_found` |
| `moderation.global_authority(uuid, uuid)` | `identity.has_role('admin')`, `identity.has_role('moderator')` |
| `moderation.has_authority(uuid, text, uuid)` | `moderation.global_authority` |
| `moderation.hold_case(text, uuid, jsonb)` | none |
| `moderation.is_hidden(text, uuid)` | none |
| `moderation.is_own_subject(uuid, text, uuid)` | none |
| `moderation.is_waiting(text, uuid)` | `moderation.is_hidden` |
| `moderation.limit_for(text, text)` | none |
| `moderation.list_actions(uuid, jsonb, text)` | `actors.actor_of x2`, `identity.has_role('admin')`, `identity.is_robot x2`, `identity.require_participant`, `kv:forbidden`, `kv:invalid x2` |
| `moderation.list_queue(uuid, text, uuid, text)` | `identity.is_robot`, `identity.require_participant`, `moderation.has_authority`, `moderation.is_own_subject`, `kv:forbidden`, `kv:invalid x2` |
| `moderation.list_word_filter(uuid)` | `identity.has_role('admin')`, `identity.require_participant`, `kv:forbidden` |
| `moderation.log_action(uuid, text, uuid, text, text, uuid, text)` | none |
| `moderation.mark_robot_case()` | none |
| `moderation.may_open_case(uuid, moderation.cases)` | `identity.is_robot`, `moderation.has_authority`, `moderation.is_own_subject` |
| `moderation.may_see_case_photo(uuid)` | `auth.uid`, `moderation.may_open_case` |
| `moderation.patch_terms(jsonb, text)` | `kv:invalid x3` |
| `moderation.profile_hidden_from(uuid, uuid)` | `moderation.is_hidden('profile')` |
| `moderation.prune_rate_counters()` | none |
| `moderation.publish_rules(uuid, text, text, text)` | `identity.has_role('admin')`, `moderation.admit('moderate')`, `moderation.require('moderate')`, `kv:forbidden` |
| `moderation.purge_account(uuid)` | `actors.actor_of` |
| `moderation.record_screening(text, uuid, text, jsonb)` | `kv:invalid` |
| `moderation.report(uuid, text, uuid, text, text)` | `identity.is_robot x2`, `identity.require_participant`, `moderation.admit('report')`, `moderation.require('report')`, `kv:invalid x2`, `kv:not_found x2` |
| `moderation.require(moderation.admission)` | `kv:%` |
| `moderation.screening_case(text, uuid, boolean)` | none |
| `moderation.screening_subject(text, uuid)` | `kv:invalid` |
| `moderation.screening_sweep_tick()` | none |
| `moderation.screening_timeout_ms()` | none |
| `moderation.set_role(uuid, uuid, text, boolean)` | `actors.actor_of`, `identity.change_role`, `identity.has_role('admin')`, `identity.is_robot`, `moderation.admit('moderate')`, `moderation.require('moderate')`, `kv:not_found x2` |
| `moderation.snapshot_photos(jsonb)` | none |
| `moderation.subject_owner(text, uuid)` | none |
| `moderation.text_hash(text)` | none |
| `moderation.trust_tier(uuid)` | none |
| `moderation.undo_action(uuid, bigint, text)` | `actors.actor_of`, `identity.advance('reinstate')`, `identity.has_role('admin')`, `identity.require_participant`, `moderation.admit('moderate')`, `moderation.require('moderate')`, `kv:forbidden`, `kv:invalid`, `kv:not_found` |
| `moderation.undo_of(moderation.actions)` | none |
| `moderation.update_word_filter(uuid, jsonb)` | `identity.has_role('admin')`, `moderation.admit('moderate')`, `moderation.require('moderate')`, `kv:forbidden`, `kv:invalid x2` |
| `notifications.deliver(bigint)` | `actors.actor_of x4`, `actors.can_act_as`, `content.target_open_to('comment', 'comment_id')`, `content.target_open_to('post')`, `graph.hidden_between`, `groups.is_organizer`, `moderation.global_authority`, `moderation.is_hidden`, `notifications.is_on` |
| `notifications.drop_push_tokens(bigint)` | none |
| `notifications.get_preferences(uuid)` | `identity.require_participant`, `notifications.is_on` |
| `notifications.is_on(uuid, text)` | none |
| `notifications.list_notifications(uuid, timestamp with time zone, uuid)` | `actors.actor_of`, `graph.hidden_between`, `identity.require_participant`, `kv:invalid` |
| `notifications.mark_seen(uuid, uuid)` | `identity.require_participant`, `kv:not_found` |
| `notifications.prune_tick()` | none |
| `notifications.purge_account(uuid)` | `actors.actor_of` |
| `notifications.push_claim()` | `actors.actor_of`, `graph.hidden_between`, `identity.can_participate`, `moderation.profile_hidden_from`, `notifications.is_on` |
| `notifications.push_done(jsonb)` | `kv:invalid` |
| `notifications.push_receipts_due()` | none |
| `notifications.push_tick()` | none |
| `notifications.queue_push()` | none |
| `notifications.record_receipts(jsonb)` | `kv:invalid` |
| `notifications.register_push_token(uuid, text, text)` | `identity.require_participant`, `kv:invalid` |
| `notifications.remove_push_token(uuid, text)` | `kv:invalid` |
| `notifications.report_items(jsonb, text)` | none |
| `notifications.set_preference(uuid, text, boolean)` | `identity.require_participant`, `kv:invalid` |
| `ops.enroll_robots(uuid, uuid, uuid)` | `actors.actor_of x6`, `identity.advance('age_adult')`, `identity.advance('approved')`, `identity.advance('invite_redeemed')`, `identity.advance('rules_accepted')`, `kv:not_a_new_account`, `kv:robots_exist` |
| `ops.give_back_sli_days(jsonb)` | none |
| `ops.grade(interval, interval, interval)` | none |
| `ops.health_alerts()` | none |
| `ops.health_checks()` | none |
| `ops.health_pulse()` | none |
| `ops.health_watch_tick(boolean)` | none |
| `ops.mark_alerts(jsonb)` | none |
| `ops.prune_tick()` | none |
| `ops.robot_check_tick(text[])` | none |
| `ops.robot_due()` | none |
| `ops.robot_stories_due()` | none |
| `ops.robots()` | `actors.actor_of x4`, `actors.hidden_robot`, `groups.is_robots`, `moderation.is_hidden('post')` |
| `ops.robots_every(integer)` | `kv:invalid` |
| `ops.robots_tidy()` | `actors.actor_of`, `groups.is_robots x3`, `identity.is_robot x4` |
| `ops.robots_try(text[])` | `kv:invalid` |
| `ops.roll_up_sli(date)` | `kv:invalid` |
| `ops.run_check(ops.expectations)` | `identity.is_last_admin` |
| `ops.sli_daily_tick()` | none |
| `ops.sli_report(integer, date)` | none |
| `ops.take_sli_days()` | none |
| `ops.unwatched_cron_jobs()` | none |
| `ops.weekly_report(date)` | `identity.is_robot x4` |
| `ops.worst(text, text)` | none |
| `ops.worst_part(ops.part[])` | none |
| `sources.claim_feeds(integer)` | none |
| `sources.due_feeds(integer)` | none |
| `sources.due_sources()` | none |
| `sources.feed_request(uuid)` | none |
| `sources.import_reason(text)` | none |
| `sources.import_request(text)` | none |
| `sources.import_row_text(jsonb, text)` | none |
| `sources.ingest_articles(text, jsonb)` | `kv:invalid`, `kv:not_active`, `kv:not_found` |
| `sources.is_source_page(uuid)` | none |
| `sources.on_feed_change()` | none |
| `sources.record_events(text, jsonb, text)` | `kv:invalid x2`, `kv:not_active`, `kv:not_found` |
| `sources.record_feed_item(sources.feeds, uuid, jsonb, text[], boolean)` | `kv:invalid` |
| `sources.record_feed_sync(uuid, jsonb, text, text, text, boolean)` | `kv:invalid x2`, `kv:not_active`, `kv:not_found` |
| `sources.record_import(text, jsonb, text)` | `library.upsert_resource('title', 'type', 'description', 'url', 'image_url')`, `kv:invalid x3`, `kv:not_found` |
| `sources.record_missing(sources.feeds, uuid, text[])` | none |
| `sources.record_sync(text, jsonb, text)` | `sources.ingest_articles`, `kv:not_found` |
| `sources.refresh_story(uuid)` | none |
| `sources.register_feed(text, text, text, text, text, text, boolean, integer, integer)` | `kv:invalid` |
| `sources.register_source(text, uuid, text, jsonb)` | `kv:invalid x2` |
| `sources.roll_up_feeds(text)` | none |
| `sources.row_contact(jsonb)` | none |
| `sources.row_languages(jsonb)` | `kv:invalid x2` |
| `sources.start_import(text)` | `kv:not_found` |
| `sources.story_preview(uuid)` | none |
| `sources.switch_feed(uuid, text)` | `kv:has_old_articles`, `kv:invalid`, `kv:not_found` |
| `sources.sync_request(text)` | none |
| `sources.sync_tick()` | none |
| `sources.withdraw_story(uuid)` | `kv:not_found` |
