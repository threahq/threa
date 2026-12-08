---
name: github-api-web
description: >-
  Call the GitHub API with curl when the gh CLI is unavailable (Claude Code web sessions).
  Use when gh fails with "command not found" and you need PRs, issues, comments or CI logs.
---

# GitHub API via curl (web sessions)

`scripts/claude-code-web-setup.sh` installs `gh` when the web environment runs it; when `gh` is still missing, use `curl` with `$GH_TOKEN`.

The web remote is a local proxy (`http://local_proxy@127.0.0.1:PORT/git/OWNER/REPO`), so derive the repo from it:

```bash
REMOTE_URL=$(git remote get-url origin)
OWNER=$(echo "$REMOTE_URL" | sed 's|.*/git/||' | cut -d/ -f1)
REPO=$(echo "$REMOTE_URL" | sed 's|.*/git/||' | cut -d/ -f2)
H=(-H "Authorization: token $GH_TOKEN" -H "Accept: application/vnd.github+json")
```

Any REST call is then `curl -s "${H[@]}" "https://api.github.com/repos/$OWNER/$REPO/..."`. Editing an existing comment (the GitHub MCP server can't do this reliably):

```bash
curl -s "${H[@]}" -X PATCH "https://api.github.com/repos/$OWNER/$REPO/issues/comments/$COMMENT_ID" \
  -d "$(jq -n --arg body "$BODY" '{body: $body}')"
```
