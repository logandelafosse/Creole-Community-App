# Events

People announce something with a date, online or in person. Others say that they are going, add it to their calendar, and hear when it changes.

## What people can do

- See upcoming events, soonest first: all, online only, or in person only.
- Create an event with a title, a date, a start time, and a place or a link. An end time and a description are optional.
- Choose the event's time zone, who it is for (everyone or a group they are in), and its language.
- Say that they are going, and take it back.
- Add an event to a calendar. On the web, a file downloads.
- Edit or cancel an event that they organize, themselves or as a page that they run, until it is over.
- Like, comment on and report an event, as with any post. Each event has one announcing post, and opening the event opens that post.

## What has to stay true

- An event is seen by the people who can see its post, and by nobody else. An event in a private group stays in that group, in the list, by its link and in notices.
- Only the organizer can edit or cancel, and only before the event is over. A cancelled event stays cancelled.
- Each time shows on the reader's own clock. When the event's clock reads something else, the event shows that too.
- A person counts once in the number going, however often they tap. Nobody can join an event that is cancelled or over.
- People going hear about a change, about a cancellation, and once before the start. A new start time brings a new reminder. Someone who isn't going hears nothing.
- An event that the word filter holds, or a change to one, waits like a post does. Only its author sees it, and people going hear of the change once it is published.
- The post can't be edited by itself, and can't be deleted while the event is still on. The organizer cancels first, and the notice goes out before the post can go.
- Creating again after a lost answer makes one event, not two.

## Drive it

1. `ann open /events`, then `ann tap "#events-create"`. Fill the form: `ann fill Title "Coffee and talk"`, `ann fill Date 2027-01-20`, `ann fill "Start time" 18:30`, `ann fill Place "Main Street library"`. `ann tap "button:Create event"` opens the event with "0 going".
2. `ben open /events`, then `ben tap "#event-row"` and `ben tap "#event-going"`. The switch says "You're going", and the number is 1.
3. `ann tap "#event-edit"`, `ann fill "#event-edit-where" "Riverside park"`, `ann tap "#event-edit-save"`, then `deliver`. `ben open /notifications` says that Ann changed the event, and tapping it shows the new place.
4. `ann tap "#event-cancel"`, then `ann tap "button:Yes, cancel it"`. The event says "Cancelled", leaves the Events list, and has no Going switch. After `deliver`, Ben has a notice.
5. A reminder: Ben creates an event and Ann says that she is going. Move it closer with `sql "update events.events set starts_at = now() + interval '30 minutes', ends_at = null where title = '<its title>'"`. Wait a minute, then `deliver`. `ann open /notifications` says that it starts soon.
6. Calendar: `ann tap "#event-add-calendar"` on an event to come. The screen says that the file downloaded.

## Gotchas

- Use a date in the future, at most two years ahead. The form takes `18:30` and `6:30 PM`. The edit screen wants the date and time together, such as `2027-01-20 18:30`, on the event's clock.
- An end earlier than the start means the next day. The form says so under the field.
- An event with no end time counts as two hours long.
- The reminder goes out an hour before the start (`events.reminder_lead_minutes`), from a job that runs each minute. `deliver` sends what that job found, but doesn't run it.
- A new account can create only a few events a day (`moderation.limit_create_event_new`).
