---
name: update-pr
description: Update a pull request description. Use when asked to update PR description, edit PR body, or refresh PR details.
---

# Update Pull Request Description

1. Read the current body: `gh pr view <n> --json number,title,body`.
2. Rewrite it in the `create-pr` description shape (Problem, Solution, Test plan), keeping what still holds and correcting what the branch changed. Verify every new claim against the diff.
3. Write the body to a file in the working tree and run `gh pr edit <n> --body-file <file>`. If that fails on the Projects (classic) GraphQL warning, use `gh api repos/{owner}/{repo}/pulls/<n> --method PATCH -F body=@<file>`.
4. Confirm with `gh pr view <n> --json body -q .body | head -20`, then delete the file.
