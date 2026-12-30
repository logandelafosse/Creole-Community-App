
export type Json = string | number | boolean | null | { [key: string]: Json | undefined } | Json[]

export type Database = {
  
  "api": {
          Tables: {
            [_ in never]: never
          }
          Views: {
            "actor_view": {
                  Row: {
                    "actor_id": string,"avatar_media_id": string | null,"bio": string | null,"claimed": boolean | null,"contact": Json | null,"description": string | null,"hours": Json | null,"kind": string,"kv_level": string | null,"languages": (string)[] | null,"links": (string)[] | null,"name": string | null,"organization_type": string | null,"place": string | null,"professions": (string)[] | null
                  }
                  ComputedFields: never
                  Relationships: [
                    
                  ]
                },"media_view": {
                  Row: {
                    "bucket": string,"height": number,"media_id": string,"path": string,"purpose": string,"width": number
                  }
                  ComputedFields: never
                  Insert: {
                           "bucket"?: string | null,"height"?: number | null,"media_id"?: string | null,"path"?: string | null,"purpose"?: string | null,"width"?: number | null
                         }
                        Update: {
                           "bucket"?: string | null,"height"?: number | null,"media_id"?: string | null,"path"?: string | null,"purpose"?: string | null,"width"?: number | null
                         }
                        Relationships: [
                    
                  ]
                },"my_actors": {
                  Row: {
                    "actor_id": string,"avatar_media_id": string | null,"kind": string,"name": string | null
                  }
                  ComputedFields: never
                  Relationships: [
                    
                  ]
                },"my_claims": {
                  Row: {
                    "claim_id": string,"created_at": string,"decided_at": string | null,"note": string | null,"page_id": string,"state": string
                  }
                  ComputedFields: never
                  Insert: {
                           "claim_id"?: string | null,"created_at"?: string | null,"decided_at"?: string | null,"note"?: string | null,"page_id"?: string | null,"state"?: string | null
                         }
                        Update: {
                           "claim_id"?: string | null,"created_at"?: string | null,"decided_at"?: string | null,"note"?: string | null,"page_id"?: string | null,"state"?: string | null
                         }
                        Relationships: [
                    
                  ]
                },"my_profile": {
                  Row: {
                    "actor_id": string,"avatar_media_id": string | null,"bio": string | null,"display_name": string | null,"kv_level": string | null,"languages": (string)[],"place": string | null,"professions": (string)[],"setup_done": boolean | null
                  }
                  ComputedFields: never
                  Relationships: [
                    
                  ]
                },"organization_types": {
                  Row: {
                    "code": string,"sort": number
                  }
                  ComputedFields: never
                  Insert: {
                           "code"?: string | null,"sort"?: number | null
                         }
                        Update: {
                           "code"?: string | null,"sort"?: number | null
                         }
                        Relationships: [
                    
                  ]
                }
          }
          Functions: {
            "accept_rules":
{ Args: { "version": number }; Returns: string
                           },
"act":
{ Args: { "action": string,"case_or_subject": Json,"note": string,"until"?: string }; Returns: number
                           },
"actor_groups":
{ Args: { "actor": string }; Returns: {
              "description": string,"group_id": string,"join_policy": string,"member_count": number,"my_role": string,"name": string,"photo_media_id": string,"visibility": string
            }[]
                           },
"add_comment":
{ Args: { "acting_as": string,"key"?: string,"post": string,"text": string }; Returns: {
              "comment_id": string,"reason": string,"state": string
            }[]
                           },
"add_to_group_chat":
{ Args: { "actor": string,"conversation": string }; Returns: undefined
                           },
"admit_apple_token":
{ Args: { "account": string }; Returns: boolean
                           },
"admit_feedback":
{ Args: { "account": string,"allow_email": boolean,"area": string,"crash": boolean,"device": string,"ip_hash": string,"key": string,"kind": string,"reply_email": string,"screenshots": (string)[] }; Returns: Json
                           },
"apple_refresh_token":
{ Args: { "account": string }; Returns: {
              "give_up": boolean,"refresh_token": string
            }[]
                           },
"approve_account":
{ Args: { "account": string,"approve": boolean }; Returns: string
                           },
"block":
{ Args: { "actor": string }; Returns: undefined
                           },
"can_create_group":
{ Args: Record<PropertyKey, never>; Returns: {
              "active_days": number,"allowed": boolean,"reason": string,"required_days": number
            }[]
                           },
"can_message":
{ Args: { "actor": string }; Returns: boolean
                           },
"cancel_deletion":
{ Args: Record<PropertyKey, never>; Returns: string
                           },
"cancel_event":
{ Args: { "event": string }; Returns: undefined
                           },
"cancel_invite_code":
{ Args: { "code_id": number }; Returns: boolean
                           },
"create_event":
{ Args: { "input": Json,"key"?: string }; Returns: {
              "event_id": string,"post_id": string,"reason": string,"state": string
            }[]
                           },
"create_group":
{ Args: { "description"?: string,"join_policy"?: string,"key"?: string,"name": string,"photo"?: string,"visibility"?: string }; Returns: string
                           },
"create_group_chat":
{ Args: { "actor_ids": (string)[],"title": string }; Returns: string
                           },
"create_invite_codes":
{ Args: { "count": number,"expires_at"?: string,"max_uses"?: number }; Returns: (string)[]
                           },
"create_post":
{ Args: { "acting_as": string,"content_language": string,"group"?: string,"key"?: string,"link"?: string,"photo_ids"?: (string)[],"text"?: string }; Returns: {
              "post_id": string,"reason": string,"state": string
            }[]
                           },
"decide_claim":
{ Args: { "approve": boolean,"claim": string,"note"?: string }; Returns: undefined
                           },
"decide_join_request":
{ Args: { "approve": boolean,"request": string }; Returns: undefined
                           },
"delete_comment":
{ Args: { "comment": string }; Returns: undefined
                           },
"delete_post":
{ Args: { "post": string }; Returns: undefined
                           },
"deliver_notifications":
{ Args: { "event_id": number }; Returns: number
                           },
"drop_push_tokens":
{ Args: { "event_id": number }; Returns: number
                           },
"due_purges":
{ Args: Record<PropertyKey, never>; Returns: {
              "account_id": string
            }[]
                           },
"edit_post":
{ Args: { "content_language"?: string,"post": string,"text"?: string }; Returns: {
              "post_id": string,"reason": string,"state": string
            }[]
                           },
"enroll_robots":
{ Args: { "keeper": string,"reader": string,"writer": string }; Returns: string
                           },
"feedback_member_code":
{ Args: Record<PropertyKey, never>; Returns: string
                           },
"feedback_quota":
{ Args: Record<PropertyKey, never>; Returns: {
              "crash_left": number,"daily_limit": number,"resets_at": string,"used": number
            }[]
                           },
"feedback_settings":
{ Args: Record<PropertyKey, never>; Returns: {
              "attach_member_code": boolean,"crash_exception": boolean,"enabled": boolean,"max_screenshots": number,"max_text_chars": number,"screenshots_enabled": boolean,"visitor_enabled": boolean
            }[]
                           },
"finish_suggestions":
{ Args: Record<PropertyKey, never>; Returns: undefined
                           },
"follow":
{ Args: { "actor": string }; Returns: undefined
                           },
"follow_counts":
{ Args: { "actor": string }; Returns: {
              "followers": number,"following": number
            }[]
                           },
"followers":
{ Args: { "actor": string,"cursor_at"?: string,"cursor_id"?: string,"page_size"?: number }; Returns: {
              "actor_id": string,"avatar_media_id": string,"followed_at": string,"kind": string,"name": string
            }[]
                           },
"following":
{ Args: { "actor": string,"cursor_at"?: string,"cursor_id"?: string,"page_size"?: number }; Returns: {
              "actor_id": string,"avatar_media_id": string,"followed_at": string,"kind": string,"name": string
            }[]
                           },
"get_case":
{ Args: { "case": string }; Returns: Json
                           },
"get_event":
{ Args: { "event": string }; Returns: {
              "description": string,"ends_at": string,"event_id": string,"event_mode": string,"going": boolean,"going_count": number,"group_id": string,"mine": boolean,"online_url": string,"organizer_actor_id": string,"organizer_avatar_media_id": string,"organizer_hidden": boolean,"organizer_kind": string,"organizer_name": string,"place": string,"post_id": string,"starts_at": string,"state": string,"time_zone": string,"title": string
            }[]
                           },
"get_gate":
{ Args: Record<PropertyKey, never>; Returns: {
              "purge_at": string,"rules_version_due": number,"state": string,"ui_language": string
            }[]
                           },
"get_group":
{ Args: { "group": string }; Returns: {
              "description": string,"group_id": string,"join_policy": string,"may_post": boolean,"member_count": number,"my_role": string,"name": string,"photo_media_id": string,"requested": boolean,"visibility": string
            }[]
                           },
"get_invite_default_days":
{ Args: Record<PropertyKey, never>; Returns: number
                           },
"get_message_policy":
{ Args: Record<PropertyKey, never>; Returns: string
                           },
"get_my_roles":
{ Args: Record<PropertyKey, never>; Returns: (string)[]
                           },
"get_post":
{ Args: { "post": string }; Returns: {
              "author_actor_id": string,"author_avatar_media_id": string,"author_hidden": boolean,"author_kind": string,"author_name": string,"comment_count": number,"content_language": string,"created_at": string,"edited_at": string,"group_id": string,"link_title": string,"link_url": string,"mine": boolean,"my_reaction": string,"photo_media_ids": (string)[],"post_id": string,"reaction_counts": Json,"shareable": boolean,"state": string,"subject_id": string,"subject_preview": Json,"subject_type": string,"text": string,"unavailable": string
            }[]
                           },
"get_preferences":
{ Args: Record<PropertyKey, never>; Returns: {
              "on": boolean,"type": string
            }[]
                           },
"get_resource":
{ Args: { "resource": string }; Returns: {
              "description": string,"image_url": string,"languages": (string)[],"post_id": string,"resource_id": string,"title": string,"type_code": string,"url": string
            }[]
                           },
"get_revisions":
{ Args: { "post": string }; Returns: {
              "content_language": string,"created_at": string,"revision": number,"text": string
            }[]
                           },
"get_rules":
{ Args: { "lang"?: string }; Returns: {
              "accepted": boolean,"body": string,"body_lang": string,"version": number
            }[]
                           },
"get_signup_mode":
{ Args: Record<PropertyKey, never>; Returns: string
                           },
"get_subscribe_url":
{ Args: Record<PropertyKey, never>; Returns: string
                           },
"get_suggestions":
{ Args: Record<PropertyKey, never>; Returns: {
              "description": string,"following": boolean,"join_policy": string,"kind": string,"member_count": number,"my_role": string,"name": string,"photo_media_id": string,"ref_id": string,"requested": boolean,"sort": number,"visibility": string
            }[]
                           },
"get_timeline":
{ Args: { "cursor"?: string,"id"?: string,"kind": string }; Returns: {
              "author_actor_id": string,"author_avatar_media_id": string,"author_hidden": boolean,"author_kind": string,"author_name": string,"comment_count": number,"content_language": string,"created_at": string,"edited_at": string,"group_id": string,"link_title": string,"link_url": string,"mine": boolean,"my_reaction": string,"next_cursor": string,"photo_media_ids": (string)[],"post_id": string,"reaction_counts": Json,"state": string,"subject_id": string,"subject_preview": Json,"subject_type": string,"text": string
            }[]
                           },
"give_back_sli_days":
{ Args: { "days": Json }; Returns: number
                           },
"group_chat_max":
{ Args: Record<PropertyKey, never>; Returns: number
                           },
"group_chat_people":
{ Args: { "conversation": string }; Returns: {
              "actor_id": string,"avatar_media_id": string,"me": boolean,"name": string
            }[]
                           },
"group_members":
{ Args: { "cursor_at"?: string,"cursor_id"?: string,"group": string,"page_size"?: number }; Returns: {
              "actor_id": string,"avatar_media_id": string,"hidden": boolean,"joined_at": string,"kind": string,"name": string,"role": string
            }[]
                           },
"group_view":
{ Args: { "group": string }; Returns: {
              "description": string,"group_id": string,"join_policy": string,"may_join": boolean,"may_leave": boolean,"may_post": boolean,"may_read": boolean,"may_see_members": boolean,"member_count": number,"my_role": string,"name": string,"photo_media_id": string,"requested": boolean,"visibility": string
            }[]
                           },
"health_alerts":
{ Args: Record<PropertyKey, never>; Returns: {
              "check_key": string,"detail": string,"items": number,"level": string,"mail_due": boolean,"observed": number,"opened_at": string,"phone_due": boolean,"repeated": boolean,"resolved": boolean,"runbook": string
            }[]
                           },
"health_checks":
{ Args: Record<PropertyKey, never>; Returns: {
              "check_key": string,"detail": string,"items": number,"kind": string,"level": string,"observed": number,"owner": string,"runbook": string,"status": string
            }[]
                           },
"health_pulse":
{ Args: Record<PropertyKey, never>; Returns: string
                           },
"import_source":
{ Args: { "error"?: string,"export": Json,"source_key": string }; Returns: {
              "announced": boolean,"failed": Json,"organizations": number,"resources": number
            }[]
                           },
"job_finish":
{ Args: { "error"?: string,"run_id": number,"stats"?: Json,"status": string }; Returns: undefined
                           },
"job_start":
{ Args: { "job": string }; Returns: number
                           },
"join":
{ Args: { "group": string }; Returns: string
                           },
"leave":
{ Args: { "group": string }; Returns: undefined
                           },
"leave_conversation":
{ Args: { "conversation": string }; Returns: undefined
                           },
"list_actions":
{ Args: { "cursor"?: string,"filter"?: Json }; Returns: {
              "action": string,"action_id": number,"by_account_id": string,"by_name": string,"case_id": string,"created_at": string,"next_cursor": string,"note": string,"scope_id": string,"scope_kind": string,"subject_account_id": string,"subject_id": string,"subject_name": string,"subject_type": string,"suspended_until": string,"undo": string
            }[]
                           },
"list_article_sections":
{ Args: Record<PropertyKey, never>; Returns: {
              "name": string,"names": Json,"position": number,"section_code": string
            }[]
                           },
"list_articles":
{ Args: { "cursor"?: string,"section"?: string }; Returns: {
              "article_id": string,"author": string,"headline": string,"image_url": string,"next_cursor": string,"post_id": string,"published_at": string,"section_code": string,"source_key": string,"teaser": string,"url": string,"versions": Json
            }[]
                           },
"list_claims":
{ Args: { "cursor"?: string }; Returns: {
              "claim_id": string,"claimant_actor_id": string,"claimant_name": string,"created_at": string,"next_cursor": string,"page_id": string,"page_name": string,"proof_media_ids": (string)[],"proof_text": string
            }[]
                           },
"list_comments":
{ Args: { "cursor_at"?: string,"cursor_id"?: string,"page_size"?: number,"post": string }; Returns: {
              "author_actor_id": string,"author_avatar_media_id": string,"author_hidden": boolean,"author_kind": string,"author_name": string,"comment_id": string,"created_at": string,"mine": boolean,"my_reaction": string,"reaction_counts": Json,"state": string,"text": string
            }[]
                           },
"list_conversations":
{ Args: { "cursor_at"?: string,"cursor_id"?: string }; Returns: {
              "closed": boolean,"conversation_id": string,"kind": string,"last_at": string,"last_message_id": string,"last_sender_actor_id": string,"last_text": string,"other_actor_id": string,"other_avatar_media_id": string,"other_name": string,"title": string,"unread_count": number
            }[]
                           },
"list_events":
{ Args: { "cursor"?: string,"group"?: string,"mode"?: string }; Returns: {
              "description": string,"ends_at": string,"event_id": string,"event_mode": string,"going": boolean,"going_count": number,"group_id": string,"mine": boolean,"next_cursor": string,"online_url": string,"organizer_actor_id": string,"organizer_avatar_media_id": string,"organizer_hidden": boolean,"organizer_kind": string,"organizer_name": string,"place": string,"post_id": string,"starts_at": string,"state": string,"time_zone": string,"title": string
            }[]
                           },
"list_invite_codes":
{ Args: { "before_id"?: number }; Returns: {
              "cancelled_at": string,"code_id": number,"created_at": string,"expires_at": string,"max_uses": number,"uses": number
            }[]
                           },
"list_invite_uses":
{ Args: { "code_id": number }; Returns: {
              "access_state": string,"account_id": string,"name": string,"used_at": string
            }[]
                           },
"list_join_requests":
{ Args: { "group": string }; Returns: {
              "actor_id": string,"avatar_media_id": string,"created_at": string,"hidden": boolean,"kind": string,"name": string,"request_id": string
            }[]
                           },
"list_learning_resources":
{ Args: { "cursor"?: string,"language"?: string }; Returns: {
              "description": string,"image_url": string,"languages": (string)[],"next_cursor": string,"post_id": string,"resource_id": string,"title": string,"type_code": string,"url": string
            }[]
                           },
"list_messages":
{ Args: { "conversation": string,"cursor_at"?: string,"cursor_id"?: string }; Returns: {
              "created_at": string,"message_id": string,"mine": boolean,"sender_actor_id": string,"state": string,"text": string
            }[]
                           },
"list_notifications":
{ Args: { "cursor_at"?: string,"cursor_id"?: string }; Returns: {
              "actor_id": string,"created_at": string,"notification_id": string,"params": Json,"seen_at": string,"subject_id": string,"subject_type": string,"type": string
            }[]
                           },
"list_organizations":
{ Args: { "cursor"?: string,"search"?: string,"type"?: string }; Returns: {
              "actor_id": string,"claimed": boolean,"description": string,"following": boolean,"name": string,"next_cursor": string,"organization_type": string
            }[]
                           },
"list_pending_accounts":
{ Args: Record<PropertyKey, never>; Returns: {
              "account_id": string,"email": string,"name": string,"waiting_since": string
            }[]
                           },
"list_people":
{ Args: { "cursor"?: string,"profession"?: string,"search"?: string,"speaks_kv"?: boolean }; Returns: {
              "actor_id": string,"avatar_media_id": string,"kv_level": string,"languages": (string)[],"name": string,"next_cursor": string,"place": string,"professions": (string)[]
            }[]
                           },
"list_queue":
{ Args: { "cursor"?: string,"scope_id"?: string,"scope_kind": string }; Returns: {
              "case_id": string,"next_cursor": string,"opened_at": string,"reasons": (string)[],"report_count": number,"subject_id": string,"subject_type": string,"wait_seconds": number
            }[]
                           },
"list_sign_in_methods":
{ Args: Record<PropertyKey, never>; Returns: {
              "id": string
            }[]
                           },
"list_staff":
{ Args: { "search"?: string }; Returns: {
              "account_id": string,"actor_id": string,"name": string,"roles": (string)[]
            }[]
                           },
"list_word_filter":
{ Args: Record<PropertyKey, never>; Returns: {
              "created_at": string,"list": string,"term": string,"version": number
            }[]
                           },
"mark_alerts":
{ Args: { "sent": Json }; Returns: number
                           },
"mark_read":
{ Args: { "conversation": string,"up_to": string }; Returns: undefined
                           },
"mark_seen":
{ Args: { "up_to": string }; Returns: undefined
                           },
"media_forget":
{ Args: { "ids": (string)[] }; Returns: number
                           },
"media_orphans":
{ Args: { "n"?: number }; Returns: {
              "bucket": string,"media_id": string,"path": string
            }[]
                           },
"media_unrecognised_uploads":
{ Args: Record<PropertyKey, never>; Returns: number
                           },
"media_unregistered_uploads":
{ Args: { "n"?: number }; Returns: {
              "bucket": string,"name": string
            }[]
                           },
"mute":
{ Args: { "actor": string }; Returns: undefined
                           },
"my_blocked":
{ Args: Record<PropertyKey, never>; Returns: {
              "actor_id": string,"avatar_media_id": string,"blocked_at": string,"kind": string,"name": string
            }[]
                           },
"my_muted":
{ Args: { "cursor_at"?: string,"cursor_id"?: string,"page_size"?: number }; Returns: {
              "actor_id": string,"avatar_media_id": string,"kind": string,"muted_at": string,"name": string
            }[]
                           },
"next_feedback_erasures":
{ Args: Record<PropertyKey, never>; Returns: {
              "erasure_id": number,"issue_number": number,"reference": string,"since": string
            }[]
                           },
"open_direct":
{ Args: { "actor": string }; Returns: string
                           },
"outbox_claim":
{ Args: { "n"?: number }; Returns: {
              "attempts": number,"created_at": string,"event_type": string,"id": number,"payload": Json
            }[]
                           },
"outbox_delivered":
{ Args: { "ids": (number)[] }; Returns: number
                           },
"outbox_failed":
{ Args: { "error": string,"event_id": number }; Returns: string
                           },
"outbox_release":
{ Args: { "ids": (number)[] }; Returns: number
                           },
"outbox_status":
{ Args: Record<PropertyKey, never>; Returns: {
              "lag_seconds": number,"oldest_pending_at": string,"parked": number,"pending": number
            }[]
                           },
"photo_backup_claim":
{ Args: { "n"?: number,"store": string }; Returns: {
              "bucket": string,"name": string
            }[]
                           },
"photo_backup_copied":
{ Args: { "checked"?: boolean,"files": Json }; Returns: number
                           },
"photo_backup_expired":
{ Args: { "n"?: number }; Returns: {
              "bucket": string,"name": string
            }[]
                           },
"photo_backup_forget":
{ Args: { "files": Json }; Returns: number
                           },
"photo_backup_state":
{ Args: Record<PropertyKey, never>; Returns: {
              "copies": number,"lost": number,"missing": number,"overdue": number,"stale": number,"unchecked": number
            }[]
                           },
"photo_backup_store_ok":
{ Args: { "store": string }; Returns: boolean
                           },
"photo_backup_unchecked":
{ Args: { "n"?: number }; Returns: {
              "bucket": string,"name": string
            }[]
                           },
"postable_groups":
{ Args: Record<PropertyKey, never>; Returns: {
              "group_id": string,"my_role": string,"name": string,"photo_media_id": string,"visibility": string
            }[]
                           },
"publish_rules":
{ Args: { "body_en": string,"body_fr"?: string,"body_lou"?: string }; Returns: number
                           },
"purge_account":
{ Args: { "account": string }; Returns: undefined
                           },
"push_claim":
{ Args: Record<PropertyKey, never>; Returns: {
              "data": Json,"lang": string,"lease": string,"notification_id": string,"params": Json,"queued_at": string,"tokens": (string)[],"type": string
            }[]
                           },
"push_done":
{ Args: { "report": Json }; Returns: number
                           },
"push_receipts_due":
{ Args: Record<PropertyKey, never>; Returns: (string)[]
                           },
"react":
{ Args: { "kind"?: string,"target_id": string,"target_type": string }; Returns: undefined
                           },
"record_feedback_erasure":
{ Args: { "erasure": number,"error": string,"outcome": string }; Returns: undefined
                           },
"record_feedback_issue":
{ Args: { "issue_number": number,"submission": string }; Returns: undefined
                           },
"record_receipts":
{ Args: { "receipts": Json }; Returns: number
                           },
"record_screening":
{ Args: { "result": Json,"subject_id": string,"subject_type": string,"text_hash": string }; Returns: string
                           },
"redeem_invite":
{ Args: { "code": string }; Returns: {
              "error": string,"state": string
            }[]
                           },
"register_media":
{ Args: { "bytes": number,"height": number,"media_id": string,"purpose": string,"width": number }; Returns: string
                           },
"register_push_token":
{ Args: { "platform": string,"token": string }; Returns: undefined
                           },
"relationship":
{ Args: { "actor": string }; Returns: {
              "blocking": boolean,"can_mute": boolean,"followed_by": boolean,"following": boolean,"muting": boolean
            }[]
                           },
"remove_member":
{ Args: { "actor": string,"group": string }; Returns: undefined
                           },
"remove_push_token":
{ Args: { "token": string }; Returns: undefined
                           },
"report":
{ Args: { "note"?: string,"reason": string,"subject_id": string,"subject_type": string }; Returns: undefined
                           },
"request_deletion":
{ Args: Record<PropertyKey, never>; Returns: string
                           },
"request_link_preview":
{ Args: { "url": string }; Returns: {
              "cached": boolean,"fetched_at": string,"image_url": string,"max_bytes": number,"max_redirects": number,"site_name": string,"timeout_ms": number,"title": string
            }[]
                           },
"robots":
{ Args: Record<PropertyKey, never>; Returns: Json
                           },
"robots_tidy":
{ Args: Record<PropertyKey, never>; Returns: number
                           },
"save_link_preview":
{ Args: { "page_image_url"?: string,"page_site_name"?: string,"page_title"?: string,"url": string }; Returns: {
              "fetched_at": string,"image_url": string,"site_name": string,"title": string
            }[]
                           },
"save_ui_language":
{ Args: { "lang": string }; Returns: undefined
                           },
"screening_backlog":
{ Args: { "n"?: number,"older_than_minutes"?: number }; Returns: {
              "subject_id": string,"subject_type": string
            }[]
                           },
"screening_subject":
{ Args: { "subject_id": string,"subject_type": string }; Returns: {
              "text": string,"text_hash": string,"timeout_ms": number
            }[]
                           },
"screening_timeout_ms":
{ Args: Record<PropertyKey, never>; Returns: number
                           },
"search_groups":
{ Args: { "cursor_id"?: string,"cursor_name"?: string,"page_size"?: number,"search"?: string }; Returns: {
              "description": string,"group_id": string,"join_policy": string,"member_count": number,"my_role": string,"name": string,"photo_media_id": string,"visibility": string
            }[]
                           },
"search_resources":
{ Args: { "cursor"?: string,"language"?: string,"search"?: string,"type"?: string }; Returns: {
              "description": string,"image_url": string,"languages": (string)[],"next_cursor": string,"post_id": string,"resource_id": string,"title": string,"type_code": string,"url": string
            }[]
                           },
"send":
{ Args: { "conversation": string,"key"?: string,"text": string }; Returns: string
                           },
"set_going":
{ Args: { "event": string,"going": boolean }; Returns: number
                           },
"set_group_photo":
{ Args: { "group": string,"photo"?: string }; Returns: undefined
                           },
"set_message_policy":
{ Args: { "policy": string }; Returns: undefined
                           },
"set_organizer":
{ Args: { "actor": string,"group": string,"on": boolean }; Returns: undefined
                           },
"set_preference":
{ Args: { "on": boolean,"type": string }; Returns: undefined
                           },
"set_role":
{ Args: { "account": string,"granted": boolean,"role": string }; Returns: boolean
                           },
"set_signup_mode":
{ Args: { "mode": string }; Returns: undefined
                           },
"set_suggestions":
{ Args: { "refs": Json }; Returns: number
                           },
"sli_report":
{ Args: { "as_of"?: string,"days"?: number }; Returns: {
              "days_rolled_up": number,"good": number,"meets": boolean,"pct": number,"sli": string,"target": number,"total": number,"window_end": string,"window_start": string
            }[]
                           },
"store_apple_token":
{ Args: { "account": string,"refresh_token": string }; Returns: undefined
                           },
"submit_age_check":
{ Args: { "birth_month": number,"birth_year": number,"store_signal"?: string }; Returns: string
                           },
"submit_claim":
{ Args: { "media_ids"?: (string)[],"page": string,"proof_text": string }; Returns: string
                           },
"suggestions_due":
{ Args: Record<PropertyKey, never>; Returns: boolean
                           },
"sync_events":
{ Args: { "error"?: string,"items": Json,"source_key": string }; Returns: {
              "past": number,"skipped": number,"synced": number
            }[]
                           },
"sync_feed":
{ Args: { "error"?: string,"etag"?: string,"feed_id": string,"items": Json,"last_modified"?: string,"not_modified"?: boolean }; Returns: {
              "ingested": number,"skipped": number,"unchanged": number,"updated": number
            }[]
                           },
"sync_source":
{ Args: { "error"?: string,"items": Json,"source_key": string }; Returns: {
              "ingested": number,"skipped": number,"unchanged": number,"updated": number
            }[]
                           },
"take_sli_days":
{ Args: Record<PropertyKey, never>; Returns: {
              "day": string,"good": number,"sli": string,"total": number
            }[]
                           },
"touch_active_day":
{ Args: Record<PropertyKey, never>; Returns: boolean
                           },
"unblock":
{ Args: { "actor": string }; Returns: undefined
                           },
"undo_action":
{ Args: { "action_id": number,"note": string }; Returns: boolean
                           },
"unfollow":
{ Args: { "actor": string }; Returns: undefined
                           },
"unmute":
{ Args: { "actor": string }; Returns: undefined
                           },
"update_event":
{ Args: { "event": string,"patch": Json }; Returns: {
              "event_id": string,"post_id": string,"reason": string,"state": string
            }[]
                           },
"update_my_profile":
{ Args: { "patch": Json }; Returns: undefined
                           },
"update_page":
{ Args: { "page": string,"patch": Json }; Returns: undefined
                           },
"update_word_filter":
{ Args: { "patch": Json }; Returns: number
                           },
"weekly_report":
{ Args: { "week_of"?: string }; Returns: {
              "measure": string,"total": number,"value": number,"week_start": string
            }[]
                           }
          }
          Enums: {
            [_ in never]: never
          }
          CompositeTypes: {
            [_ in never]: never
          }
        }
}

type DatabaseWithoutInternals = Omit<Database, '__InternalSupabase'>

type DefaultSchema = DatabaseWithoutInternals[Extract<keyof Database, "api">]

export type Tables<
  DefaultSchemaTableNameOrOptions extends
    | keyof (DefaultSchema["Tables"] & DefaultSchema["Views"])
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
        DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])
    : never = never
> = DefaultSchemaTableNameOrOptions extends { schema: keyof DatabaseWithoutInternals }
  ? (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
      DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])[TableName] extends {
      Row: infer R
    }
    ? R
    : never
  : DefaultSchemaTableNameOrOptions extends keyof (DefaultSchema["Tables"] & DefaultSchema["Views"])
  ? (DefaultSchema["Tables"] & DefaultSchema["Views"])[DefaultSchemaTableNameOrOptions] extends {
      Row: infer R
    }
    ? R
    : never
  : never

export type TablesInsert<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never = never
> = DefaultSchemaTableNameOrOptions extends { schema: keyof DatabaseWithoutInternals }
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Insert: infer I
    }
    ? I
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
  ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
      Insert: infer I
    }
    ? I
    : never
  : never

export type TablesUpdate<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never = never
> = DefaultSchemaTableNameOrOptions extends { schema: keyof DatabaseWithoutInternals }
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Update: infer U
    }
    ? U
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
  ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
      Update: infer U
    }
    ? U
    : never
  : never

export type Enums<
  DefaultSchemaEnumNameOrOptions extends
    | keyof DefaultSchema["Enums"]
    | { schema: keyof DatabaseWithoutInternals },
  EnumName extends DefaultSchemaEnumNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"]
    : never = never
> = DefaultSchemaEnumNameOrOptions extends { schema: keyof DatabaseWithoutInternals }
  ? DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"][EnumName]
  : DefaultSchemaEnumNameOrOptions extends keyof DefaultSchema["Enums"]
  ? DefaultSchema["Enums"][DefaultSchemaEnumNameOrOptions]
  : never

export type CompositeTypes<
  PublicCompositeTypeNameOrOptions extends
    | keyof DefaultSchema["CompositeTypes"]
    | { schema: keyof DatabaseWithoutInternals },
  CompositeTypeName extends PublicCompositeTypeNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"]
    : never = never
> = PublicCompositeTypeNameOrOptions extends { schema: keyof DatabaseWithoutInternals }
  ? DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"][CompositeTypeName]
  : PublicCompositeTypeNameOrOptions extends keyof DefaultSchema["CompositeTypes"]
  ? DefaultSchema["CompositeTypes"][PublicCompositeTypeNameOrOptions]
  : never

export const Constants = {
  "api": {
          Enums: {
            
          }
        }
} as const
