# auth.md

How an agent authenticates against the Threa API.

Threa runs no OAuth authorization server and has no dynamic client
registration, so there is nothing at `/.well-known/oauth-authorization-server`
or `/.well-known/oauth-protected-resource` to follow. This file is the
authoritative description instead. Credentials are bearer API keys, minted by a
workspace member in the app and handed to the agent out of band.

## Audience

Agents acting inside one Threa workspace: a local coding agent, a CI job, a
notifier, or a persistent bot. Human sign-in is a separate, browser-only flow
and is not available to agents.

## Getting a credential

There is no registration endpoint. A workspace member creates the key in the
app and copies it once; Threa cannot show it again.

- **Personal access key** (`threa_uk_…`) — created under Settings → API keys.
  Carries the creator's identity and access, and can never do more than they
  can. Messages it sends are attributed to them, flagged as sent via the API.
- **Bot key** (`threa_bk_…`) — created from a bot's own settings, after making
  the bot. Acts as its own participant in the workspace, and must be added to
  the streams it should see. A personal bot belongs to one member; a shared bot
  belongs to the workspace and is created by an admin.

Each key carries a set of scopes chosen at creation and editable afterwards
(`messages:read`, `messages:write`, `memos:read`, `delegations:write`, and so
on). A user key can also carry the admin scopes `members:write`, `bots:manage`,
`bots:create:shared`, and `workspace:admin`, which grant nothing unless its
user holds that power; bot keys cannot, and no key can carry `workspace:owner`.
A key with an admin scope must expire within 90 days. The full scope table is
at <https://threa.io/developers/authentication.md>.

## Using the credential

Send the key as a bearer token on every request:

```http
GET /api/v1/workspaces/{workspaceId}/me HTTP/1.1
Host: app.threa.io
Authorization: Bearer threa_uk_…
```

The key is bound to one workspace, so `{workspaceId}` in the path must match
it. `GET /me` requires no scope and returns the principal behind the key
(`user` or `bot`) — the cheapest way to confirm a key is live and pointed at
the right workspace. A request with no key returns `401`. From API version
`2026-12-14`, a key missing the endpoint's scope returns `403` with code
`INSUFFICIENT_SCOPE`, the scopes the endpoint needs in
`details.requiredScopes`, and a
`WWW-Authenticate: Bearer error="insufficient_scope", scope="..."` header; ask
the key's owner to add those scopes. Versions before `2026-12-14` return `404`
for a missing scope, the same as a resource that isn't there.

A rate-limited request returns `429` with code `RATE_LIMITED` and a
`Retry-After` header: wait that many seconds before retrying.

To retry a write safely after a timeout, send an `Idempotency-Key: <uuid>`
header on every POST, PATCH, PUT or DELETE, and the same value when you retry.
For 24 hours a repeat of the same request returns the first response again,
with `Idempotent-Replayed: true`, instead of running twice. The same key on a
different request returns `422` `IDEMPOTENCY_KEY_REUSED`; while the first
request is still running it returns `409` `IDEMPOTENCY_KEY_IN_PROGRESS`, so
retry. Server errors, `429` and approval prompts are not kept, so the same key
runs the request again, including the approved retry with `Threa-Approval`.
Keys are per credential, and multipart uploads ignore the header.

The API is versioned by date. Each key is pinned to a version when minted, so
requests need no version header; `Threa-Version: <date>` overrides the pin for
one request.

## Revoking

The member who owns the key revokes it under the same settings screen. Only a
hash of the key is stored, and revocation takes effect immediately.

## Machine-readable

- <https://threa.io/.well-known/api-catalog> — RFC 9727 catalog
- <https://threa.io/openapi.json> — OpenAPI 3.0 contract
- <https://threa.io/llms.txt> — markdown index of the developer docs
- <https://threa.io/.well-known/agent-skills/index.json> — agent skills index
