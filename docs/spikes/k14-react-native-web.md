# K14 spike: is Expo web good enough for the web target?

Date: 2026-12-15. Status: report done; Logan's decision pending (see ADR 0010).

## Short answer

Yes, for an invite-only beta where the phone apps come first. Expo web already builds and renders the app shell. The real gaps are push notifications (none on web), sharing (patchy browser support) and photo editing; each has a cheap fallback. Nothing found so far calls for a separate Next.js app.

## What was checked, and how

| Area | Result | How it was checked |
| --- | --- | --- |
| App shell and tabs | Works. Every tab route renders its heading and the five-tab bar, light and dark, with no page errors and no horizontal overflow. | CI renders the web export in Chromium on every PR (`tools/ui-evidence`, K11). |
| NativeWind styles on web | Works, including the dark color scheme. | Same CI render. |
| Bundle size | 1.42 MB of JS for web today (Android 3.80 MB, iOS 3.81 MB). Routes are split into small chunks. | `npm run build`, budget in `tools/release/bundle-budget.json`. |
| Accessibility lint | Same rules apply; screens and the UI kit are shared code. | ESLint a11y rules run on `apps/**` and `packages/ui/**`. |
| Long lists (FlashList) | Expo's SDK 58 docs list `@shopify/flash-list` as supporting web. Not measured yet with real data. | [Expo FlashList docs](https://docs.expo.dev/versions/v58.0.0/sdk/flash-list/). Measure in K52 (home feed). |
| Photo picking | Supported on web, but only from a button press, there is no cancel event, and the result is a browser `File`. Cropping and EXIF differ. | [Expo ImagePicker docs](https://docs.expo.dev/versions/latest/sdk/imagepicker/). |
| Sharing | Web Share API only: limited browser support, HTTPS only, and no sharing of local files. | [Expo Sharing docs](https://docs.expo.dev/versions/latest/sdk/sharing/). |
| Push notifications | Not available on web; `expo-notifications` supports Android and iOS only. | [Expo Notifications docs](https://docs.expo.dev/versions/latest/sdk/notifications/). |
| OAuth sign-in | Not tested yet: it needs Google and Apple keys and a hosted Supabase project. | Check in K27 when the keys exist. |
| Universal links | Web URLs are the links themselves, so no app-side setup; the link site is K63. | Plan. |

## Gaps and what each costs

| Gap | Fallback on web | Cost |
| --- | --- | --- |
| No push | The notifications inbox (K72) shows everything; optional email digest later. | Small. Inbox is planned anyway. |
| Share sheet missing on some browsers | Copy-link button when `Sharing.isAvailableAsync()` is false. | Small, one component. |
| Photo crop and EXIF differ | Upload the original; resize on the server or in the media module. | Small to medium, in the media issues. |
| OAuth redirect flow | Supabase's web redirect flow instead of native sign-in. | Medium; known pattern, decided in K27. |
| Signed-in only web (K103 default) | Nothing public to render for search engines, so no server rendering is needed. | None. |

## What this means for the code

Module `index.ts` files stay free of `react-native` (already enforced by lint), so a Next.js app could reuse them if the decision changes later. No production code depends on this spike.
