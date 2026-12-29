# Messages

Two members write to each other in private, or a few of them share a group chat. New messages arrive while the screen is open.

## What people can do

- Start a conversation from a member's profile, with Message.
- See their conversations, latest first, with the number of unread messages.
- Write and read messages, and show earlier ones.
- Start a group chat with members they follow, and give it a name.
- See who is in a group chat, open a person's profile from there, and leave the chat.
- Report a message that isn't theirs.
- Choose in Settings who can message them: everyone, people they follow, or nobody.

## What has to stay true

- Only the people in a conversation can read it. The exception is a reported message: moderators see it with up to five messages before it.
- The choice in Settings holds for a new conversation, an old one, and being put in a group chat. With "People I follow", someone the member wrote to can still answer. With "Nobody", the member can't write either.
- A block stops messages both ways. The other person gets the same words as for a closed inbox, so a block is never given away.
- In a group chat, two people with a block between them don't see each other's messages or see each other listed. Everyone else sees both.
- A person sees a group chat from the moment they joined it. Someone who left can't be added back.
- A group chat holds at most 10 people. When only one is left it closes: they can read it, but not write.
- Pages take no part in messages.
- A message that the word filter holds shows only to its sender. Nobody else is told, and no number changes.
- Sending again after a lost answer sends one message. Typed text stays when sending fails.
- Nobody is told that their message was read.

## Drive it

1. `ann open /home`, then `ann tap "Open Ben Member's profile"` and `ann tap "#profile-message"`. An empty conversation opens.
2. `ben open /messages`. Then `ann fill "#chat-composer" "Hello Ben"` and `ann tap "#chat-send"`. `ben look`: the conversation is there with 1 unread, with no reload.
3. `ben tap "Ann Member"` opens it, and the unread number goes. Ben answers the same way, and `ann look` shows the answer.
4. A group chat: Ann follows Ben and one more member from their profiles. `ann open /messages`, `ann tap "button:New group chat"`, `ann fill "Chat name" "Potluck plans"`, `ann tap "checkbox:Ben Member"`, the same for the other one, then `ann tap "button:Start chat"`. The chat opens, and `ann tap "#chat-people"` lists all three.
5. Leaving: `ben tap "button:Leave chat"`, then `ben tap "button:Leave"`. The chat is gone from Ben's list. When the third person leaves too, Ann's says that it is closed, and Send is off.
6. A lost answer: `ann lose send`, then send. The text stays with an error. Send again: one message shows.
7. Who can write: `ben go /settings` and `ben tap "#message-policy-nobody"`. Ann's next message is refused, her text stays, and the screen says why. Put it back with `#message-policy-everyone`.

## Gotchas

- An empty conversation doesn't show in either person's list. It appears with its first message. A group chat shows from the start.
- The newest message comes first in the printed screen. On the phone it is at the bottom.
- On the web, reporting is a button beside the message. On a phone, press and hold.
- The people in the New group chat form are checkboxes, and only members whom the person follows are there. No screen adds a person to a chat later.
- A new account can send 50 messages a day (`moderation.limit_message_new`).
