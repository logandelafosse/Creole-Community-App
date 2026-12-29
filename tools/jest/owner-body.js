// The owner's form (.github/PULL_REQUEST_TEMPLATE/owner-review.md), filled in, for tests.
exports.ownerBody = `## Problem statement

A hidden profile still shows its name.

## End goal

| Once this merges | Proof |
| --- | --- |
| Nobody sees the name | Database test 153 |

## Overview of the solution

Each read asks whether the person is hidden.

**Who can see or do something new:** nobody.

**Who loses something:** everyone loses the name.

**Left out:** messages.

**Turned down, and why:** a neutral label, which would change an earlier decision.

## Sharp edges

| What could go wrong | How it's handled | What's left |
| --- | --- | --- |
| A read loses a later fix | It starts from the newest version | Nothing known |

**To undo it:** a new migration puts the earlier version back.

## Verification

**Reviewer's verdict:** pass. They tried to read the name as a visitor.

**Reviewed change:** 000000000000

- \`npm run pr-ready\` passed.
`;
