---
name: verify-app
description: Use before marking a change done that alters what people see or can do. Proves it with a test, and by using the real app as a member.
---

# Verify the app

1. Render the screen in a Jest test with React Native Testing Library, querying by role and label.
2. Check the largest text size and a screen reader label for every control.
3. Use the real app, as below, for a change to what people can do. A change to looks alone needs steps 1, 2 and 4.
4. Export the bundles: `npx expo export -p web -p android -p ios`.
5. For device flows, add or update a Maestro flow in `.maestro/`. Run the gate flow on an Android emulator with a fake-account build: `cd apps/mobile && EXPO_PUBLIC_FAKE_ACCOUNT=1 npx expo run:android --variant release`, then `maestro test .maestro/gate.yaml` from the repo root. In CI the `smoke` workflow runs the same flow (docs/testing.md, Device tests).

## Use the app as a member

An agent that didn't write the change does this. Tests check what somebody thought of. This finds the rest.

1. Read [the map of features](features/README.md), then the file of each feature that the change touches. If the change alters what a file says, change the file too.
2. `npm run member -- start` runs the app of this checkout with a real server, five people and no hosted project. `npm run member` prints the commands. For a cloud session, see "In a cloud session" in `docs/setup/local.md`.
3. Do the steps under "Drive it", then the ways to break it from the map's first page.
4. Report each problem with who does what, what they see and what they should see. Something that was wrong before the change is still worth a line, but it doesn't block it. A way to see or do what someone shouldn't goes to the coordinator in private, never in a pull request (`.agents/playbooks/security-fix.md`).
5. `npm run member -- stop`. Pictures stay in `.local/member/`.

What this can't show: phones (keyboard, push, camera, Android Back), outside services that need a key, and what only many people at once would cause.

## Before reporting done

Run `npm run pr-ready`. In the PR, name the test that renders the screen, and what you did as a member and saw.
