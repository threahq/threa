---
name: respond-to-pr-review
description: Systematically triage and respond to PR review comments. Use when asked to check PR comments, address review feedback, respond to reviewers, or fix issues raised in code reviews.
---

# Respond to PR Review

Every review comment gets one explicit disposition, judged on technical merit, never on the reviewer's severity label. CodeRabbit runs on project rules (`docs/invariants.md`); treat it like human review.

- **Accept**: real; fix it in this PR and reply with the fix.
- **Acknowledge**: real but out of scope; reply with why and the planned follow-up. Leave the thread open.
- **Dispute**: incorrect; reply with the concrete technical reason, citing the INV id or spec.

## Steps

1. PR number: given, or `gh pr view --json number -q .number`.
2. Fetch threads with resolution state:

   ```bash
   gh api graphql -F owner='{owner}' -F repo='{repo}' -F pr=<n> -f query='
   query($owner: String!, $repo: String!, $pr: Int!, $after: String) {
     repository(owner: $owner, name: $repo) {
       pullRequest(number: $pr) {
         reviewThreads(first: 100, after: $after) {
           pageInfo { hasNextPage endCursor }
           nodes { id isResolved
             comments(first: 20) { nodes { author { login } body path line createdAt updatedAt } } }
         }
       }
     }
   }'
   ```

   Page with `-F after=<endCursor>` while `hasNextPage`. Issue-level comments: `gh api repos/{owner}/{repo}/issues/<n>/comments`.

3. Triage every unresolved thread, every resolved thread with a new reply, and every comment whose `updatedAt` is later than your last reply (an edit is new input). Read the code before deciding.
4. Fix accepted comments, commit, push.
5. Reply to each thread, body from a file:

   ```bash
   gh api graphql -f query='
   mutation($thread: ID!, $body: String!) {
     addPullRequestReviewThreadReply(input: { pullRequestReviewThreadId: $thread, body: $body }) { comment { id } }
   }' -f thread='<thread_id>' -f body="$(cat <reply-file>)"
   ```

   End each reply with `🤖 _Response by [Claude Code](https://claude.com/claude-code)_`.

6. Resolve Accept and Dispute threads; Acknowledge threads stay open:

   ```bash
   gh api graphql -f query='mutation($thread: ID!) { resolveReviewThread(input: { threadId: $thread }) { thread { isResolved } } }' -f thread='<thread_id>'
   ```

7. Report one line per comment: source, file:line, disposition, action.
