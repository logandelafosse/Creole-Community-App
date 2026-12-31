# App design

The look of the app comes from one approved design: the softer PRD redesign on
Logan's design canvas ("Louisiana Creole community app: PRD redesign", the
version with rounded cards on a warm background). Every screen and component
follows it. This page turns that design into rules for React Native.

If a screen needs something this page doesn't cover, build it from the tokens
and kit components below and note the gap in the PR. Don't invent a new look.

## The feel

Soft and friendly, not boxy software. Rounded white cards float on a warm sand
background. Every control is a pill. There are no hard borders, except on text
inputs. The Creole flag colours (green, gold, red) and the iris purple of the
app icon appear as small accents, never as large blocks. Headings are friendly and a little bold.
Photos sit in round or very rounded frames. The one drawing is the iris from
the app icon (see The iris below); there are no other illustrations.

## Tokens

All colours, fonts, radii and shadows live in `packages/ui/tailwind.config.js`
and nowhere else. Never write a hex colour, a font name or a pixel radius in a
component or screen: use the class names below. Every text and background pair
is tested for 4.5:1 contrast in light and dark (`contrast.test.ts`); add any new
pair you use to `contrastPairs`. Non-text pairs (a field's edge, a switch track,
a selected chip, an icon on its button) are tested for 3:1 in `nonTextPairs`.

| Role | Class | Light | Used for |
| --- | --- | --- | --- |
| Ground | `bg-background` | warm sand `#FAF1DE` | screen background |
| Ink | `text-foreground` | `#1B2444` | body text, headings |
| Card | `bg-card` | white | cards, rows, sheets, tab bar, inputs |
| Lavender | `bg-muted` | `#E9DEF9` | segmented controls, avatars, notes, buttons inside cards |
| Soft text | `text-muted-foreground` | `#474C62` | meta lines, captions |
| Iris purple | `bg-primary` | `#6A35B8` | the main action on a screen, my chat bubbles, links |
| Gold | `bg-accent` | `#F7C233` | active tab, selected language, the compose button |
| Gold tint | `bg-accent-soft` | `#FCE7A4` | Jou Jòrdi badge, Kouri-Vini notes, event dates |
| Green | `bg-success`, `bg-success-soft` | `#2E7D4F`, `#DBEEDF` | on toggles, Nouzòt badge, language pills |
| Purple tint | `bg-info-soft` | `#E3D4FA` | language tags on posts |
| Red | `text-destructive`, `bg-destructive-soft` | `#A8201A`, `#FBE1DA` | liked heart, report, block, delete |
| Selected | `bg-selected` | iris purple `#5A2AA5` | selected chip, selected header language |

In December 2026 the blue became the iris purple of the app icon (the
"Garden" scheme): main actions, links and language tags are purple, and the
sand, ink, gold and red are unchanged. Light mode then moved to "Iris led":
the sand tint became a lavender tint (segment tracks, avatars, buttons inside
cards) and selected chips became iris purple, so purple carries the selected
and tinted states. Dark mode did not change.

Dark mode: the design was drawn in light only. The `-dark` values are ours,
made to keep the same feel (deep navy ground, raised cards, the same gold) and
to pass the contrast test. Pair every colour class with its `dark:` class, as
the kit does.

Settings, "Light or dark", holds the app in one mode or follows the phone
("Match my phone", the default). The choice stays on the device
(`apps/mobile/src/appearance.ts`). Where a class can't go, take the mode from
`useColorScheme` in `@kv/ui/native` and pass it to `color()`; React Native's own
hook doesn't know the choice on the web, and lint fails on it.

Type: Atkinson Hyperlegible for body text (chosen for older readers), Bricolage
Grotesque for headings. Use `Text` variants, never a raw font family:

| Variant | Size | Font |
| --- | --- | --- |
| `display` | 32 | Bricolage Grotesque Bold |
| `heading` | 21 | Bricolage Grotesque Bold |
| `title` | 19 | Bricolage Grotesque Bold |
| `body` | 17 | Atkinson Hyperlegible |
| `label` | 16 | Atkinson Hyperlegible Bold |
| `caption` | 15 | Atkinson Hyperlegible |

Body text is 17, larger than the usual 16, on purpose. Text always follows the
phone's text size setting.

Radius: `rounded-card` (26) for cards and coloured rows, `rounded-row` (22)
for list rows and photo frames, `rounded-sheet` (30) for the top of sheets,
`rounded-full` for buttons, chips, toggles, inputs' ends and avatars.

Shadow: `shadow-soft` on cards, rows, the tab bar and secondary buttons, tinted
with the navy ink. Inside a card or a sheet, buttons drop the shadow and use
`bg-muted`: the kit does this itself, so a secondary `Button` or an unselected
`Chip` placed in a `Card` or `Sheet` turns lavender. The dimmed backdrop behind
a sheet is the ink at half strength in light mode and the night ground in dark.

Spacing: screens have 16 points of side padding; cards sit 12 from the edge;
stacks use a gap of 10 to 14.

## The iris

The iris from the app icon, without its square (`iris-mark.png` and
`iris-mark-dark.png` in `apps/mobile/assets/`, drawn with `IrisMark`), appears
in three places only, and empty states stay text only:

- The tab header: 34 points, before the app's name, in place of the flag dots.
- The first steps in (Language and Sign in): 120 points with the app's name
  under it, above the screen's title (`Placeholder hero`).
- The splash screen: the iris on the icon's ground, white in light mode and
  `#1E1238` in dark mode, so opening the app looks like the icon (Logan,
  2026-12-23). Expo Go shows the app icon instead; a release build shows the
  real splash. Android 12 and later cut the splash to a circle 192 points wide,
  so the leaf tips stay inside it.

The picture is hidden from screen readers; the app's name beside or under it
is read instead.

## Screen tops

Two kinds, and one exception:

- Tab screens (Home, News, Community, Library, Messages): the app header with
  the app's name, the language, Notifications (a bell, with a dot while
  something is unseen) and Settings, then the screen's large title.
- Every screen opened from another one: the kit's `ScreenTop`, a round white
  Back button with a soft shadow, the screen's name as a heading, and an
  optional text action at the end (Cancel, Leave chat). `Placeholder` draws it
  for every screen in the app's stack; Back returns to the screen before, or to
  Home when the screen was opened from a link. Post, chat, Learning, a resource
  and the feedback screens use it directly; forms that make something (a post,
  an event, a group, a group chat) show their name with Cancel and no Back.

- An article on a phone (`ArticleReader`) is the publisher's own page between our
  bars. On top: `ScreenTop` with the publisher's name, and the languages as chips
  when there are two. At the bottom, on `bg-card`: Like, Comments (the main
  action) and Open in browser. The comments open in a `tall` sheet over the page.
  Our bars follow light and dark; the page keeps the publisher's own look.

The gate's steps keep the large title with no Back. Under the step of an
account with a session are Sign out and the link to the team.

## Kit components

Use `@kv/ui/native` for every control. Restyle the kit, not a screen, when the
look needs to change.

- `Button`: a pill, at least 48 tall. `primary` (purple) for the one main action
  on a screen, `secondary` (white with a soft shadow) for the rest, `accent`
  (gold) for language choices and compose, `destructive` (red tint, red text)
  for block, report and delete, `ghost` for quiet text actions. Pressed
  buttons shrink slightly (97%).
- `Chip`: a pill toggle for filters and multiple choice. Selected chips are
  ink with white text; others are white with a soft shadow.
- `Card`: white, `rounded-card`, soft shadow, no border, 16 padding.
- `ListRow`: plain inside a card; use `variant="card"` for a free-standing
  white row in a list.
- `Input`: white, fully rounded, a 1.5 point muted purple-grey border (the one border
  the design keeps, so fields read as fields).
- `PickInput`: an `Input` with a round chevron button at its end that opens a
  short list of choices as radio chips in a `Sheet`, two a row (one a row at
  large text sizes). People can type or pick; the birth month uses it.
- `Tabs`: a lavender pill track with the selected tab as a white pill. A selected
  pill that is under 3:1 against its surroundings (this one, the current tab,
  the chosen language) also has a `foreground` edge; others keep a transparent
  edge of the same width, so nothing shifts.
- `Sheet`: white, `rounded-sheet` top corners, a small grab handle. It moves above
  the keyboard; one with a text field uses `scrolls`, so its buttons can be reached.
  `tall` is for a list with a bar under it, such as an article's comments: most of the
  screen's height, on the ground colour.
- `FormScroll`: the scrolling part of a screen with text fields. It ends above the
  keyboard on both phones, and one tap presses a button while the keyboard is up.
  `Placeholder` uses it, and so do the forms that draw their
  own top. A search tab passes `headerHeight`; around a list, use `KeyboardRoom`. A
  screen with a bar at its bottom (chat, comments, feedback) uses React Native's
  `KeyboardAvoidingView` with `behavior="padding"` instead, and a long text there
  scrolls in its box, so the button stays in view.
- `Avatar`: round. With no photo it shows initials on lavender.
- `CoveredPhoto`: a photo in a moderation case. A dashed frame with a button until the
  person asks to see it, then the whole photo. In the frame it says when the photo is
  loading, didn't load (with a button to try again), or is gone.
- `EmptyState`, `ErrorState`: text and one action, no pictures.

## Screen patterns

- Header: on the main tabs, the app's name in the heading font with three
  small flag-colour dots before it, then the language button, then the icon
  buttons. Each screen's own title sits under it in the display size.
- Language switch: four pill buttons, two a row, the current one gold, on the
  welcome and settings screens. In the header of every main screen it is one
  white pill with the current code (EN, FR, KV or ES) that opens a sheet with
  the four. (ES was added after the approved mockup, which shows EN, FR and KV
  in one header pill and three equal buttons; the change waits on the owner.)
- Tab bar: white, rounded top corners, a soft shadow above it. The active tab's
  icon sits in a small gold pill, and its label is ink.
- Feed: a greeting at the top, then a rounded "write a post" bar with a gold
  pencil button, then cards. Source badges are small tinted pills (gold for
  Jou Jòrdi, green for Nouzòt).
- Messages: other people's bubbles are white with a shadow; mine are purple.
- Photos: show members' and groups' photos in round frames or `rounded-row`
  frames. With no photo, show a lavender (`bg-muted`) placeholder, never a drawing.
- Post photos (`PostPhotos`): in a list, one photo keeps its own shape (cut only when
  taller than 3:4 or flatter than 3:1), and two to four share a grid. On the post's own
  screen every photo shows whole.
- Library resources: an icon says what each one is (book, document, video, audio,
  music or website): large on the lavender tile when there is no picture, and in a
  small card-coloured circle on the picture when there is one (Logan, 2026-12-24).
- Library videos: on its own screen, a YouTube video's whole picture is the play button,
  with a purple circle and a play sign in the middle. YouTube's player then takes the
  picture's place, in its own look, with nothing of ours over it and square corners.
- Library podcasts: headphones are their icon, wherever the show is. On its own screen, one
  on Spotify has the same play button on the lavender tile. Spotify's player then takes its
  place, 352 points high, in its own look and with nothing of ours over it.
- Toasts (`Toast`): an ink pill above the tab bar with a small gold dot. It
  slides up, stays 8 seconds and leaves on its own; taps go through it.
- The dev version (`apps/mobile/src/dev/DevVersion.tsx`, never the one members
  use): a gold "Dev version" pill at the foot of the status bar, over every
  screen, and a toast after each sign-in that what you do there isn't
  permanent. Both lie over the screens, so the layout is the one members get.

## App icon

A purple Louisiana iris with yellow signals, in front of three green leaves that
make an N, on white. Logan chose it on 2026-12-29, until an artist's final
design replaces it. iOS shows it on `#1E1238` in dark mode and a grayscale
version when tinted; Android has no dark icon, so its adaptive icon stays white,
with the drawing inside the safe circle and a one-colour version for themed
icons. Dev builds add a red band.
The SVG sources are in `docs/design/app-icon/`; the PNGs in `apps/mobile/assets/`
are exported from them.

## Motion

Small and optional: content rises 8 points as it appears, sheets slide up,
pressed buttons shrink to 97%, a liked heart pops once. All motion stops when
the phone's Reduce Motion setting is on.

## What doesn't carry over from the web mockup

The design was drawn as a web page. These parts change in the app:

- The striped, dashed photo placeholders use a CSS gradient React Native can't
  draw. The app uses a plain lavender (`bg-muted`) fill with a dashed border instead.
- The mockup's shadow is two layered CSS shadows. The app uses one soft shadow
  (`boxShadow`, which React Native draws on iOS, Android and web with the new
  architecture). Older Android shadows may look flatter.
- Fonts can't follow `font-weight`: each weight is its own font file, so the
  kit picks the bold file by name. Don't use `font-bold` on body text; use the
  `label` variant or `font-body-bold`.
- `text-wrap: balance` on headings has no React Native equivalent; long
  headings wrap normally.
- Hover colours have no meaning on a phone; pressed states replace them.
- The mockup's header has a notifications bell where the app also needs
  Settings, so the header has both.
- The mockup's Kouri-Vini words came from Nouzòt and Jou Jòrdi. In the app all
  Kouri-Vini text still comes only from checked catalog entries (ADR 0007).
