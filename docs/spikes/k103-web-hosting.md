# K103: free hosts for the web app

Date: 2026-12-19. Status: options for Logan; he picks (ADR 0012). Owner rule: tools must be free.

The web app is plain static files (`web.output: "single"`), so any static host works. `tools/release/prepare-web.js --host <name>` writes what each host needs to answer every path, such as `/post/<id>`, with `index.html`. Limits were read from each host's own docs on 2026-12-19; plans change, so check again before choosing.

| Host | Free limits | Fallback to the app | Notes |
| --- | --- | --- | --- |
| GitHub Pages, from this public repo | Site at most 1 GB; soft limit 100 GB bandwidth a month; 10 builds an hour unless deployed by an Actions workflow; deploys over 10 minutes fail. Free only for public repos. | `404.html` (a copy of `index.html`, served with status 404) and `.nojekyll` (Jekyll would drop the `_expo` folder) | Without a custom domain the app lives at `logandelafosse.github.io/Creole-Community-App`, so it needs `WEB_BASE_URL=/Creole-Community-App`. One site per repo, so dev and prod need two repos or a custom-domain split. GitHub's Pages limits page says: "GitHub Pages sites shouldn't be used for sensitive transactions like sending passwords or credit card numbers." The app sends sign-in codes to Supabase, not to Pages, but Logan should judge that line. No custom headers. |
| Cloudflare Pages | Unlimited bandwidth and static requests; 500 builds a month, one at a time; 20,000 files a site; 25 MiB a file. | Automatic when there is no top-level `404.html` | Serves at the root of its `*.pages.dev` name or a custom domain, so no base path. A project each for dev and prod. Custom headers through a `_headers` file. |
| Netlify | 300 credits a month, a hard limit with no top-up on Free: 20 credits per GB of bandwidth, 15 per production deploy, 2 per 10,000 requests. | `_redirects` with `/*    /index.html   200` | The smallest allowance of the three: roughly 15 GB a month, or 20 deploys. Free can't buy more credits; when they run out, every site of the team is paused ("Site not available") until the next billing cycle or an upgrade ([Resume paused projects](https://docs.netlify.com/manage/billing/resume-paused-projects/)). |

Recommendation: Cloudflare Pages. It has no bandwidth cap, serves at the root (no base path to keep in step with sign-in redirects), needs no extra file, and takes a dev and a prod project. GitHub Pages is the simplest if Logan would rather keep everything on GitHub; its soft limits are ample for an invite-only beta.

The current web export is 84 files and about 3.3 MB, well inside every host's file limits.

Sources: [GitHub Pages limits](https://docs.github.com/en/pages/getting-started-with-github-pages/github-pages-limits), [Cloudflare Pages limits](https://developers.cloudflare.com/pages/platform/limits), [Cloudflare Pages SPA fallback](https://developers.cloudflare.com/pages/configuration/serving-pages/), [Cloudflare Pages plans](https://pages.cloudflare.com/), [Netlify credit-based plans](https://docs.netlify.com/manage/billing/billing-for-credit-based-plans/credit-based-pricing-plans/), [Netlify: resume paused projects](https://docs.netlify.com/manage/billing/resume-paused-projects/), [Expo: publishing websites](https://docs.expo.dev/guides/publishing-websites/).
