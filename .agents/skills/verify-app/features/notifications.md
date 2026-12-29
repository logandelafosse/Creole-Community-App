# Notifications

A list of what happened to a person: a message, a comment, a follower, an answer, a change to an event. The bell at the top of each tab shows a dot when something is new.

## What people can do

- See their notifications, newest first, and tap one to open what it is about.
- See which ones are new since their last visit.
- Turn each kind on or off in Settings.
- Allow push on a phone. The app asks once, on the first visit to Messages or Notifications.

The kinds are: messages, comments on their posts, new followers, requests to join their groups, answers to their own requests, page claims and their answers, changes to events they are going to, cancelled events and reminders. A warning, or a post or comment of theirs that was hidden, makes one too.

## What has to stay true

- People see only their own notifications.
- Nobody is told about what they did themselves, or about somebody that they block or mute, or who blocks them. Page claims are the exception.
- A notice is only for something the person may open. Someone who left a private group hears nothing more from it.
- A notice about a decision (a warning, hidden content, an answer to a request) doesn't say who decided. It can't be turned off for a warning or for hidden content.
- A kind that is off makes no notice and no push. Turning it on again doesn't bring back what was missed.
- One happening makes one notice. A repeat by the same person about the same thing within ten minutes updates the unseen one instead of adding another.
- A message that was read before delivery makes no notice.
- A notice holds no text that a member wrote. A name in it follows the profile, and a hidden profile shows as "Someone".
- When the thing is gone, the notice still opens a screen that says so.

## Drive it

1. A follower: `ann open /home`, `ann tap "Open Ben Member's profile"`, `ann tap "button:Follow"`, then `deliver`. `ben open /home` shows the bell as "Notifications, New".
2. `ben tap "button:Notifications"`. The row says that Ann started following Ben, and has a "New" mark. Tapping it opens Ann's profile.
3. `ben open /home` again: the bell has no dot. In the list, the row is still there without "New".
4. A message: Ben isn't in the conversation. Ann writes, then `deliver`. Ben's row "Ann Member sent you a message" opens the conversation.
5. Turning one off: `ben open /settings`, `ben tap "#notification-toggle-new_message"`. The switch goes off and stays off after a reload. Ann's next message makes no row, but still shows as unread in Messages. Turn it on again.

For notices about events, see [Events](events.md).

## Gotchas

- Nothing arrives without the timed job. It runs each minute, and `deliver` runs it now.
- The open list doesn't change by itself. Leave it and come back, or reload. The dot is asked for when a tab shows and when the app comes back to the front.
- Opening the list marks everything as seen. The "New" marks stay until the next visit.
- Reading a message in Messages doesn't clear a notice that is already there.
- Push needs a phone. In the web app, check the list instead.
- Notices are kept for 90 days (`notifications.keep_days`).
