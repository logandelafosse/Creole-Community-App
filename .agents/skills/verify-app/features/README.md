# Map of features

What people can do in the app, screen by screen, and what has to stay true while they do it. Read this page first, then the file of each feature that a change touches. `docs/architecture/map.md` is the other map: what the app is made of.

Every screen in `apps/mobile/app/` belongs to one feature in this table, and `tools/__tests__/member.test.js` fails when one doesn't. A pull request that changes what a feature does changes its file here.

| Feature | Screens |
| --- | --- |
| [Signing up and in](sign-up.md) | `(gate)/language`, `(gate)/sign-in`, `(gate)/age`, `(gate)/invite`, `(gate)/approval`, `(gate)/rules`, `(gate)/profile`, `(gate)/suggestions`, `(gate)/closed`, `index` |
| [Posts and Home](posts.md) | `(app)/(tabs)/home`, `(app)/compose`, `(app)/post/[id]` |
| [People and pages](people.md) | `(app)/actor/[id]`, `(app)/actor/edit/[id]`, `(app)/actor/claim/[id]`, `(app)/actor/followers/[id]`, `(app)/actor/following/[id]`, `(app)/directory`, `(app)/people`, `(app)/edit-profile` |
| [Groups](groups.md) | `(app)/(tabs)/community`, `(app)/group/[id]`, `(app)/group/new`, `(app)/group/manage/[id]`, `(app)/group/queue/[id]`, `(app)/group/case/[id]` |
| [Events](events.md) | `(app)/(tabs)/events`, `(app)/event/[id]`, `(app)/event/new`, `(app)/event/edit/[id]` |
| [Messages](messages.md) | `(app)/(tabs)/messages`, `(app)/conversation/[id]`, `(app)/group-chat/new` |
| [Notifications](notifications.md) | `(app)/notifications` |
| [News and library](news-and-library.md) | `(app)/(tabs)/news`, `(app)/(tabs)/library`, `(app)/resource/[id]`, `(app)/learning` |
| [Reports and moderation](moderation.md) | `(app)/moderation/queue`, `(app)/moderation/case/[id]`, `(app)/moderation/claims`, `(app)/community-rules` |
| [Admin](admin.md) | `(app)/admin/index`, `(app)/admin/log`, `(app)/admin/rules`, `(app)/admin/word-filter` |
| [Settings and leaving](settings.md) | `(app)/settings`, `(app)/delete-account`, `(gate)/deletion` |
| [Feedback](feedback.md) | `feedback/index`, `feedback/write`, `feedback/screenshot`, `feedback/review`, `feedback/sent`, `feedback/history` |

## Using the app

`npm run member` prints every command. The app, the database, sign-in, photos, live messages, server functions and timed jobs are the real ones, on this machine.

- `npm run member -- start` takes about two minutes. Run `npm run member -- doctor` before the first step and after anything odd.
- Each step prints what the person sees, the server calls it made, and what went wrong, in lines that start with `!`.
- Do what a person does: tap what they can see. `open /route` is for a link that somebody shares. Look in the database (`sql`) only to check what a step did, never to do it. The exception is time: to make something old, change its date there.
- What one person does to another needs both of them. Look at the other one's screen too.
- Take a picture (`shot`) of a result that goes in a pull request.

## Trying to break it

The steps in a feature's file show that it works. Problems hide next to them. For each feature that a change touches, try these, and write down what you saw:

1. **Everyone else.** Do it as each person it isn't for: somebody blocked, muted, removed, suspended, not in the group, not signed in yet. Then look for a trace of what they shouldn't see: a name, a count, a notice, a picture.
2. **The promise.** Read each sentence on the screen and check it. Does the button do what it says, for everyone who sees it? Does the server refuse something that the screen offered?
3. **The way back.** After each step, go back, reload, and undo. Is anything lost, stuck or left over? Can the person get out of it again without help?
4. **A bad connection.** Do the step with `offline`, `slow`, `twice` and `lose <call>`. Did it happen once, not twice and not never? Does the screen say what happened?
5. **The other kinds.** A rule for posts should hold for comments, events, messages, pages and photos too. Try the same thing on each.
6. **Both of them changed it.** Two people change the same thing, or one changes it while the other has it open.
7. **Limits.** Nothing, one, very many, very long, and the same again right away.
8. **Who hears about it.** After each decision, look at the person it is about. Do they learn what happened and what to do next? Does anybody get a notice they shouldn't, or one about something they saw already?

Make a list before you start: each line of "What people can do", with the ways above that fit it. Tick them off as you go, note a problem once and move on. In the trial of this page a tester got through one or two features in 200 steps, so give each tester no more than that, and say at the end what nobody reached.

A problem is something a person would notice, or shouldn't be able to do. Say who does what, what they see, and what they should see. Grade it with `docs/agents/severity.md`.
