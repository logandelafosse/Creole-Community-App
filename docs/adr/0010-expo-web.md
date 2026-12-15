# 0010: Expo web is the web target

Status: proposed (plan default, waiting for Logan to confirm)

The web version of the app is the Expo web export of `apps/mobile`, not a separate Next.js app.

Why: the K14 spike (`docs/spikes/k14-react-native-web.md`) found the app shell renders on web and every gap (push, sharing, photo crop, web OAuth) has a small fallback. One codebase is cheaper for a small team.

Consequence: module `index.ts` files stay free of `react-native`, so a Next.js app could reuse them later. Web-only fallbacks live behind platform checks in the module that owns the feature.
