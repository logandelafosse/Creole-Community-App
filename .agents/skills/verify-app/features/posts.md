# Posts and Home

People write posts, with photos or a link, to everyone or to a group. Others read them on Home, like them, comment, and report them.

## What people can do

- Write a post with text, up to four photos and one link, in a chosen language.
- Post as themselves, or as a page that they run.
- Post to everyone or to a group they are in.
- Switch Home between Everyone and Following.
- Like a post and comment on it. Comments are one list: nobody answers a single comment.
- Edit or delete their own post, which then says it was edited. Delete their own comment; a comment can't be edited.
- Report a post or comment that isn't theirs.

## What has to stay true

- `content.visible_to` decides who sees a post, on every screen: groups, blocks, hiding and deleting count everywhere.
- A post that the word filter holds stays out of sight for everyone but its author and staff. The author is told.
- Sending again after a lost answer makes one post, not two.
- A draft survives leaving the screen, and goes away when the post is sent, or on Discard draft.
- Numbers of likes and comments match what the reader can open.

## Drive it

1. `ann open /home`, then `ann tap "#home-write"`, `ann fill "#compose-text" "Hello from Ann"` and `ann tap "#compose-send"`. Home shows "Your post is up." with the post on top.
2. `ben open /home`. The post is there. `ben tap "Like Ann Member's post"`: the number goes up.
3. `ben tap "Hello from Ann"` opens the post. Ben comments, and `ann reload` shows the comment.
4. Photos: `ann tap "#home-write"`, `ann photo "Add photos"`, once for each photo, then send. They show on Ben's Home.
5. A lost answer: `ann lose create_post` before sending. The screen says to try again, and sending again makes one post.

## Gotchas

- A new account can post only a few times in a day. `sql` shows the limits: `select * from kernel.config where key like 'moderation%'`.
- Home doesn't change by itself. Reload, or pull down.
