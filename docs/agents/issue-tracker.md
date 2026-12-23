# Issue tracker rules

- Planning: Linear, team Bioready, project "Louisiana Creole community app". Issues are named by K-code (K1 to K110) in build order.
- Bugs: GitHub Issues in this repo, labeled `bug`.
- One PR per issue. The PR title starts with the K-code, and the description names it.
- Decision issues ask Logan for a product choice. Build on the stated default; stop only where the plan says the decision blocks an issue.
- In-app feedback goes to a separate private GitHub repo (its name is a secret, `KV_FEEDBACK_REPO`; never write it in this repo). Its issues hold members' own words. When one is a real bug, copy it to this repo as a new issue labelled `bug`, with a description written fresh: what goes wrong, the steps, the app version and platform. Never copy the member's text (not even a quote), the member code, the reference, a screenshot or anything read from one, the private issue's number or link, an email address, or anything about another member. Then comment the public issue's link on the private issue, so the link goes one way only, private to public. An agent does this only in a session Logan starts with access to the private repo. Details: `docs/runbook/feedback.md`, "Copying a bug to the public repo".
