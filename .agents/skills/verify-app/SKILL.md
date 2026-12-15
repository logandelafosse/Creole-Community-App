---
name: verify-app
description: Use before marking a UI issue done. Proves the screen works with a test or a screenshot.
---

# Verify the app

1. Render the screen in a Jest test with React Native Testing Library, querying by role and label.
2. Check the largest text size and a screen reader label for every control.
3. Export the bundles: `npx expo export -p web -p android -p ios`.
4. For device flows, add or update a Maestro flow in `.maestro/`.

## Before reporting done

Run `npm run pr-ready`. Attach a screenshot or name the test that renders the screen in the PR.
