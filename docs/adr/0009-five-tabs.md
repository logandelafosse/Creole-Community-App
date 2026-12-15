# 0009: Which five tabs

Status: proposed (plan default, waiting for Logan to confirm)

The tab bar has five tabs: Home, News, Community, Library and Messages. Events is not a tab; it opens from a button on Home and on Community.

Why: the PRD allows at most five tabs and the architecture lists six sections. Events is the section people reach least often from a cold start, and it fits naturally under Home (what's on) and Community (group events).

Consequence: the tab bar is one config array in `apps/mobile/src/navigation/tabs.ts`. Changing the answer means editing that array (a test keeps it at five or fewer known sections) and the Maestro selectors that name tabs.
