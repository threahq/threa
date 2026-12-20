---
name: build-feature
description: Build a planned feature as a stacked PR chain — per-chunk Opus-low implement, Opus-high adversarial verify, gh-stack PR, Opus-low PR review, bounded fixes, and a final whole-stack adversarial pass. Use when asked to /build-feature or to build out a plan as stacked PRs.
---

# Build a feature as a reviewed stacked-PR chain

One chunk at a time: implement, adversarially verify, fix, stack the PR, review the PR, fix, next chunk. Then one adversarial pass over the whole stack. This skill is the opt-in for stacked delivery; without it, a scope ships as one PR.

Slow is fine. Two failure modes are not: reviewing your own fixes in circles until quota dies, and stopping at the first hindrance with nothing shipped. Every bound below blocks one of those.

## Agents

Opus at every layer unless the user names another model.

| Role                 | Effort            | Owns                                                                |
| -------------------- | ----------------- | ------------------------------------------------------------------- |
| Orchestrator         | session           | sequencing, git, gh-stack, triage, gates                            |
| Planner              | `high`, one agent | plan and PR-stack breakdown; never implements                       |
| Implementer          | `low`             | one chunk's diff in the working tree, no commits                    |
| Adversarial verifier | `high`            | correctness, races, edge paths, plan conformance, reuse (INV-35/37) |
| PR reviewer          | `low`             | runs `/code-review <PR#>` on the opened PR                          |
| Whole-stack reviewer | `high`            | cross-PR seams, plan conformance, stack hygiene                     |

Reviewers may fan out parallel lenses as one broad pass. Implementers and fixers never delegate: a fixer that delegates is how the spiral starts.

## Plan first

- Build only from a plan with a PR-stack breakdown: each chunk is one PR with deliverables, enumerated tests, exclusions and its base branch. A chat message is not a plan.
- No plan: one planner drafts it; publish it to Seer and link it from each PR body.
- Start building once the plan is published. Wait only if the user asked for a checkpoint, or the plan needs a decision that reverting the PRs can't undo: dropping or rewriting production data, a breaking public API change, deleting a user-facing surface. Append-only migrations, new tables, new endpoints and flagged rollouts are routine.
- Deferred items in the plan are binding: don't build them.

## Per chunk

1. **Brief**: write the binding plan sections, deliverables, neighbor files to imitate, enumerated tests, exclusions and `base_ref` to a file; agents get the path.
2. **Implement**: one implementer. Then run the brief's typecheck and tests yourself and read the diff.
3. **Adversarially verify**: one verifier with the brief, the diff (`git add -A -N` first so new files show up in `git diff`) and the gate summary. It re-derives behavior from the diff, walks the race and edge paths the plan names, and reports only concrete findings with a failure scenario. It does not rerun green suites.
4. **Triage and fix**: one disposition per finding, one batched fix, one targeted recheck.
5. **Stack the PR**: load the `gh-stack` skill first. `gh stack init <branch>` for the first chunk, `gh stack add <branch>` after that, both **before** committing (they switch branches and carry the uncommitted work). Commit, open the PR, `gh stack submit --auto --open`. From chunk 2 on, `gh stack view --json` must report a `Stack #NNNN`.
6. **Review the PR**: one `/code-review <PR#>`. Triage, fix accepted findings in one batch, push. One `/code-review` per PR: a confirmation re-run is a fresh broad pass that finds new things forever. Other reviewers' threads wait for the whole-stack stage.

## Triage

Every finding gets one disposition, recorded in the PR body or chunk notes:

- **Accept**: real and in scope; fix it in this chunk.
- **Refute**: wrong; one line of evidence (code path, test, INV id). A refuted finding gets no rematch.
- **Defer**: real but outside the plan; note it in the PR body and carry it to the whole-stack review.

A **blocker** is a finding whose consequence is a wrong result for a user, lost or corrupted data, bypassed authorization, or a missing plan deliverable. Every other survivor is minor: it goes to the PR body's known issues and the run continues.

## Don't spiral

Per chunk: two broad passes (step 3's verify, step 6's `/code-review`) and three fix batches (the batched fix, the recheck fix, the post-review fix). Nothing else is authorized.

- Each broad pass yields a finding set frozen at triage. The recheck sees only accepted findings and the lines changed for them, and may report only an unfixed accepted finding or a regression the fix introduced.
- **Tripwire:** a fix round that touches lines a previous round touched, without a strictly smaller accepted set, is a spiral. Stop, report, ask.
- Gates sit outside the budget: a red typecheck or test is fixed however many attempts it takes, and an exhausted review budget never ships a red gate.
- A refutation is void if a later fix changes the code it cited.

## Don't stall

None of these is a reason to stop:

- A red gate. Try genuinely different hypotheses; escalate after three distinct ones have failed, all written down.
- A failed, timed-out or truncated child. Check `git status` first; the work is usually on disk. Resume or replace it. **A dead child is not a consumed fix round.**
- A reviewer you disagree with: refute with evidence.
- A chunk bigger than planned but inside its ownership boundary: build it.
- Missing optional credentials or no local smoke path: use a deterministic substitute and record the caveat.
- Pre-existing failures you surfaced: fix them in-branch (INV-22).

Stop and ask only for: a blocker surviving the fix budget, the tripwire, three failed hypotheses on one gate, a mid-flight plan change that drops data, breaks a public contract or removes a user-facing surface, or evidence the chunk must coordinate a second independently owned lifecycle (then propose a split along it). That list is closed.

## After the last chunk

1. `git fetch origin main`; `gh stack sync --prune` if `main` moved; recompute `<tip>`. Confirm every PR is in the Stack and CI is green.
2. One whole-stack reviewer over `git diff origin/main...<tip>`: cross-PR seams, invariants invisible inside one chunk, every planned chunk built, nothing deferred smuggled in, PR bodies matching what shipped. Disposition every open review thread in the same batch with `/respond-to-pr-review`.
3. UI features: a throwaway Playwright pass with screenshots at 1440px and 390px (scroll inner containers; fullPage misses them), read the PNGs, delete the spec.
4. Fold each finding into the PR that owns it: `gh stack checkout <branch>`, fix, commit, `gh stack rebase --upstack`, `gh stack push`. One batch, same budget as a chunk.

Before starting, check `gh pr list` for open PRs touching the same files; a mid-build collision costs a squash and rebase.
