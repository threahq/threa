---
name: create-pr
description: Create a pull request with a dense, verified description. Use when asked to create a PR, open a PR, or submit changes for review.
---

# Create Pull Request

Self-review, write a dense verified description, open the PR. Invoking this skill is the request for all of it.

## Flow

1. **Context**: `git status -sb`, `git log origin/main..HEAD --oneline`, and read `git diff origin/main...HEAD`.
2. **Draft Problem and Solution before verifying.** Each claim becomes an assertion step 3 holds against the code: "the prune is atomic" is description and correctness check at once.
3. **Self-review and verify every claim literally.** Substantial changes also run `/code-review`. Fix findings in the branch and report them honestly.
4. **Test plan** with real run results. Required CI is the `CI` workflow; `Regression Tests` and full browser runs are advisory, and a red advisory run gets triaged, never assumed a flake. Scary, complicated or large changes get the full browser run before merge: comment `/e2e` on the PR (top layer only, for a stack).
5. **Create.** Run `gh stack view --json` first.
   - Not stacked: body to a file, `gh pr create --base main --title "…" --body-file <file>`.
   - Stacked: `gh pr create --base <parent-branch> …` (the branch below this one), then `gh stack submit --auto --open`. Submit is what links the PRs into a GitHub Stack, and `--open` keeps them out of draft. Confirm `gh stack view --json` shows a `Stack #NNNN`. The `gh-stack` skill owns the contract.
   - Return the PR URL.

## Description

```markdown
## Problem

[2–4 sentences. The defect or limitation with real files, symbols, ids. Why it matters.]

## Solution

[Shape in one sentence, then the mechanism as tight bullets: real functions, files,
numbers. Decisions as "X over Y — reason" only where a real alternative existed.
Deliberate deviations and out-of-scope items: one line each, so a reviewer doesn't
"fix" them.]

## Test plan

- [x] suite — N pass
- [ ] not done — honest reason
```

Match weight to the change: a one-file PR gets a sentence or two per section. No file inventory.

- Name real things: `resolveActorRecipients`, `20260613064500_sync_log_retention.sql`. "The relevant helper" means unverified.
- Concrete numbers ("30-day horizon", "200ms skeleton delay"), never "configurable".
- Never check an unrun box.
- Understated, and honest about what's not covered.

## Title

Conventional commit: `<type>: specific summary` (`feat`, `fix`, `refactor`, `perf`, `docs`, `test`, `chore`, `ci`). The squash commit takes the title, so it alone says what changed: `feat: sync_log retention with below-floor bootstrap fallback`, not `feat: update sync`.
