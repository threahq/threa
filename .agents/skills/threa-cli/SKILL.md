---
name: threa-cli
description: >-
  Use the Threa workspace client well, either as the `threa` command-line tool
  (on PATH via `npm install -g @threahq/cli`, or run in-repo with `bun packages/cli/src/cli.ts`) or as the Threa MCP
  tools (a `threa` stdio server, tools like whoami / search / send_message /
  get_delegation / claim_delegation / release_delegation). Use when working inside or against a Threa workspace:
  answering "what did we decide / how do we do X" from workspace memory, posting
  or resuming a conversation, running a delegated task to completion, searching
  messages or attachments, or paging large lists. Covers the CLI's JSON output and
  exit-code contract, ref forms, identity-first ordering, memory-before-humans,
  the conversation resume pattern, the delegation inspect/claim/heartbeat/finish-or-release loop with
  persistent tokens, the one `search` command's what selection, cursor paging,
  calling any public API operation (admin ones included) with `threa api` or the api_search / api_call tools,
  the human-approval loop, missing-scope errors, and rate-limit pacing.
---

# Using the Threa workspace client

`threa` is a command-line client for one Threa workspace. The same core is served over MCP with `threa mcp serve`. One key, one workspace, bound at startup. No command and no tool takes a workspace id.

Prefer the CLI when you have a shell. Check for it first: `threa whoami` if it is on PATH, otherwise `npx -y @threahq/cli whoami`, or `bun /abs/path/to/threa/packages/cli/src/cli.ts whoami` from a checkout. If you are an MCP client with the tools loaded instead, use the tool named in each section (the tool names are given alongside the commands).

## The CLI contract

- The CLI prints short human text by default, even when piped. Pass `-o json` (or `--json`, any position in the argv) when you want to parse the output as JSON.
- Exit code `0` is success, `1` is an API or tool error, `2` is a usage error (unknown command or flag, missing argument). On `1` and `2` the error is one JSON object on stderr: `{ code, message, hint?, details? }`.
- Results follow the API envelope: a single resource under `data`, a list as `{ data, hasMore, cursor? }`, a search as `{ data: [...] }`.
- The MCP tools return the same JSON; a failure is an `isError` result carrying `{ code, message, hint?, details? }`.

## Channel sessions have a different `send` (use `reply` to answer)

If your session is bridged through the Threa remote-control channel, you also have the channel MCP server (`threa-channel`) with `send` and `reply` tools bound to channel invocation ids. Those are the ONLY way to answer a `<channel>` event: `reply` closes the request. This skill's `threa messages send` command (and the workspace server's `send_message` tool) posts a plain message as the API key's identity and never closes a channel request. Rule: answering a channel event → channel `reply`; posting anything else into a stream → `threa messages send`. If you answer a channel event with `threa messages send`, the message appears but the request stays open until it expires.

## Start with `whoami`

Run `whoami` (tool `whoami`) before anything else. It confirms the key works, tells you whether you are a `user` or a `bot` principal, and reports the workspace and base URL you are bound to. A user key acts as the person and posts attributed to them; a bot key acts as the bot, and only a bot key can request access to a delegation's stream. Knowing which you are avoids surprises later.

## Refer to streams and users by slug

You rarely need to look up an id first. Any stream argument takes a `stream_…` id or a `#channel-slug`: the `streams read` positional, `messages send`/`labels add`/`labels remove`/`docs list`/`docs create`/`docs move --to` stream refs, `search --stream`, `conversations list --stream`, `messages find-by-metadata --stream` (tools `read_stream`, `send_message`, `apply_label`, `remove_label`, `list_docs.stream_id`, `create_doc.stream_id`, `move_doc.to_stream_id`, `search.stream_ids`, `list_conversations.stream_id`, `find_messages_by_metadata.stream_id`). Any user argument takes a `usr_`/`bot_` id or an `@user-slug`. A ref that matches nothing or is ambiguous fails before any API call with `code: "UNRESOLVED_REF"`, listing the candidates or pointing you at `streams list`/`users list`.

Two things you cannot do this way, by design of the API: an `@user-slug` will not stand in for your DM with that user (DM streams hide their counterpart on the wire), and bots and personas are not queryable by slug. For a DM, find its `stream_…` id with `threa streams list --type dm` and `threa streams read <id> --members`; for a bot or persona, pass its id.

## Archived streams stay readable

If your key could read a stream before it was archived, it still can. `threa streams read`, `threa conversations read`, and `threa search` (tools `read_stream`, `read_conversation`, `search`) work on an archived stream and on any thread under it. A send, edit, or delete there fails with code `STREAM_READ_ONLY`.

By default `threa streams list` leaves out archived streams and their threads, and `threa conversations list` leaves out the conversations in those streams. Pass `--archived` to either command (tools `list_streams` and `list_conversations` with `include_archived: true`) to include those rows, which carry `archived: true` in JSON and print `[archived]` in text output. Refer to an archived channel by its `stream_…` id, which `threa streams list --archived` shows; its `#channel-slug` fails with `UNRESOLVED_REF`.

## Payloads name their authors

Read results already carry author identity, so you seldom need a second call to name who said what. Message rows carry `author: { id, type, name, slug? }` (a bot or persona author has no slug and its name comes from `authorDisplayName`). Conversations carry a `participants` array parallel to `participantIds` with each participant's name and slug. Stream members carry name and slug. Message search results, attachment rows, and conversations also carry `stream: { id, name?, type? }` — and `rootStream` when the stream is a thread — so you can name the scope without a `streams read`. Use these fields directly instead of listing users or streams per id.

## Look up emoji instead of guessing

A message renders an emoji from its `:shortcode:`, and each workspace adds its own custom emoji to the standard set. `threa emoji list --query <word>` (tool `list_emoji`) matches shortcodes, aliases and search keywords. `--type custom` lists only the workspace's uploads and `--type native` only the standard set. Write the entry's `shortcode` exactly as returned.

When you write or react on behalf of the key's owner, `threa emoji list --most-used` (tool `list_emoji` with `most_used: true`) returns the emoji that person uses most in their own messages and reactions, most-used first, so you can pick emoji the way they would. It counts only the owner's usage and leaves out emoji they never used. `--type`, `--query` and `--limit` still apply. It needs a user key: a bot key gets `USER_KEY_REQUIRED`, because a bot has no usage of its own to read.

## Search memory before asking a human

`threa search "<idea>" --what memos` (tool `search` with `what: "memos"`) searches GAM, the knowledge Threa extracts from this workspace's conversations: decisions, learnings, procedures, context, references, action items. When the question is "what did we decide", "how do we do X", "why is it this way", or "who owes what", the answer usually already lives there. Search it before you ask a person or guess.

- The query is semantic by default and optional. Pass the idea you are after even if you do not know the exact wording; leave it empty (`--what memos` with no query) to browse the most recent memos.
- Pass `--exact` to match a literal phrase.
- Narrow with `--stream`, `--knowledge-type`, `--memo-type`, `--tag`, `--scope`, and `--before`/`--after`.
- When you are answering a specific message, `threa memos recall "<message>"` (tool `recall_memos`) returns only the memos a model judged relevant to it, at most 5, or `(nothing relevant)`. It runs a model per call, so recall once per message and use search to explore.
- Follow a hit with `threa memos get <id>` (tool `get_memo`) to see the source messages it was extracted from, so you can cite or verify the origin.

## Docs

A doc is a markdown document hosted by a stream. `threa docs list [<stream-ref>] [--query q]` (tool `list_docs`) finds docs across the workspace by title, or only the docs one stream hosts when given a stream ref; it pages with `--after` like other lists, and `--archived` includes archived docs. `threa docs read <doc-id>` (tool `read_doc`) prints the whole doc with a `<!-- blk_… -->` marker line before each block.

- `threa docs edit <doc-id> --reason r --old a --new b [--block blk_…]` (tool `edit_doc`) changes text in place. Read before you edit. Copy each `--old` verbatim from one block of the read output (never across a marker line); trailing whitespace and surrounding blank lines are ignored. `--block blk_…` (tool `block_id`) confines the edit to that block.
- `--old`/`--new` repeat and pair by position (tool `edits: [{ block_id?, old, new }]`). Every edit in a call applies together, or nothing is written. A value that starts with a dash, such as a list item, needs the `=` form: `--old="- AWS key is live"`. To tick a task: `--old "[ ] text" --new "[x] text"`.
- `--reason` is one line shown to people on the stream's timeline: what changed and why.
- A 409 (`DOC_EDIT_TEXT_NOT_FOUND`, `DOC_EDIT_TEXT_AMBIGUOUS`, `DOC_SECTION_NOT_FOUND`) means the text moved or matched twice. Re-read the doc (`details.scope.markdown` holds the current text) and retry with a tighter anchor.
- `threa docs create [<stream-ref>] --title t --body - --reason r` (tool `create_doc`) starts one; `--reason` is required with a body. Without a stream ref the doc is top-level, private unless `--visibility` says otherwise, and only a user key can create it.
- `threa docs check <doc-id> --item "<task text>" --reason r [--uncheck] [--block blk_…] [--nth N]` (tool `check_doc_task`) ticks or unticks one `- [ ]` item by its exact text, rewriting its whole block so `foo` never hits `foo bar`; `DOC_TASK_AMBIGUOUS` lists duplicates as `{blockId, nth, line}` for `--nth`/`--block`; needs `docs:read` and `docs:write`.
- `threa docs comment <doc-id> --block blk_… --body <text|->` (tool `comment_on_doc`) posts a comment into that block's thread, starting the thread on the first comment; needs `docs:read` and `messages:write`. A 404 `DOC_SECTION_NOT_FOUND` means the block is gone: re-read for current ids.
- `threa docs move <doc-id> (--to <stream-ref> | --top-level [--visibility v])` (tool `move_doc`, `to_stream_id: null` for top-level) rehosts a doc or lifts it out of its host; only a user key may lift one. Only its creator or a workspace admin can move it, so a bot key moves only docs its bot created (403 `DOC_MOVE_FORBIDDEN`). 400 `DOC_HOST_TYPE_INVALID` or `DOC_E2E_HOST_NOT_ALLOWED` means the target can't host docs; 400 `DOC_MOVE_CYCLE` means the target is the doc or a descendant. Needs `docs:write`.

## Conversation create and resume

A conversation groups a run of messages under a stream's root. To hold a threaded exchange across multiple sends:

1. On the first send, pass `--new-conversation` (tool: `start_conversation: true`). The result includes `conversationId`.
2. Save that `conversationId`.
3. On every later send in the same exchange, pass `--conversation <saved id>` (tool: `conversation_id`) instead of `--new-conversation`. Setting both is an error before any HTTP call.

The resumed conversation must live under the same root stream as the target, or the API returns 400 `CONVERSATION_NOT_IN_ROOT`. Read a conversation and a page of its messages together with `threa conversations read <id>` (tool `read_conversation`).

`messages send` auto-generates a client message id (`mcp-<uuid>`) when you omit `--client-message-id`, so a retried send never double-posts; it is returned as `clientMessageId`. To dedup across separate attempts, stamp your own `--metadata k=v` (a flat string map) and check with `threa messages find-by-metadata k=v` (tool `find_messages_by_metadata`) before posting, for example `github.pr=org/repo#42`. Send content can be `-` to read from stdin, which is how you post a long body without shell-quoting it.

## The delegation loop

A delegation is a task handed to a local agent. Run the whole loop, and treat the claim token as the thing that keeps the task yours.

1. Run `whoami` first, as with every workspace task.
2. `threa delegations list` (tool `list_delegations`) shows open tasks. Pass `--since <ISO>` to poll for tasks whose availability changed after that instant. This uses `status_changed_at`, so automatically reopened tasks appear even when they were created earlier.
3. Inspect a candidate with `threa delegations get <id>` (tool `get_delegation`) before accepting it. This returns the brief and context-reference pointers without claiming or exposing claim secrets.
4. To accept it, generate and persist an idempotency key (8 to 128 chars), then run `threa delegations claim <id> --label "who you are" --idempotency-key <key>` (tool `claim_delegation`). The result includes a `claimToken` shown once. Historical rows still stored as `expired` are absent from list results but may be inspected and claimed directly by id.
5. The token is persisted to `~/.threa/state.json` (mode 0600, keyed by workspace and delegation), so lifecycle calls reuse it across separate invocations. The MCP server shares the same store.
6. The claim has a 15-minute TTL. Run `threa delegations update <id>` (tool `update_delegation`) before it lapses. Pass `--note "..."` to report progress and renew; omit it for a manual heartbeat. Newly lapsed claimed or running tasks reopen automatically and return to polling results.
7. Close the attempt using exactly one path: complete or fail using `threa delegations finish <id> --outcome complete|fail` (tool `finish_delegation`), or release a controlled stop with `threa delegations release <id>` (tool `release_delegation`). Completion can post `--result <md>` and `--metadata k=v`; failure requires `--error <msg>`. Successful finish clears the stored token. Successful release clears only the matching stored token, preserving any replacement token; failed or ambiguous calls preserve it.

Token recovery: The `update`, `finish`, and `release` commands read the stored token, so you normally omit it. Pass `--claim-token <t>` (tool parameter `claim_token`) to override it or to recover it on another machine. If you crashed mid-task, re-run `claim` with the same persisted idempotency key: it re-keys your own live claim and hands back a fresh token and lease instead of a 409. A 409 `DELEGATION_NOT_OPEN` means the task is not currently claimable or re-keyable. Inspect its `status` and `claimExpiresAt`; another runner may hold it, it may be settled, or a lapsed-but-unswept claim may need to wait for the sweep to reopen it.

If you are a bot key and cannot claim a task because the bot lacks a grant on its stream, run `threa delegations request-access <id>` (tool `request_delegation_access`) to file an approval card. A user key cannot do this; a user's access follows the person, who should join the stream.

## Choose the right search

One `search` command covers all three kinds; pick with `--what`, and pass only the filters that `--what` supports (passing another one is an error that names it).

- **`--what messages`**, default full-text: you know the words that appear in the message. Add `--semantic` when you know the idea but not the wording, or `--exact` to match the query as a literal phrase. Query required.
- **`--what memos`**: search workspace memory (see the memory section). Query optional and semantic; an empty query browses recent memos.
- **`--what attachments`**: search files by filename or extracted content, then `threa attachments get <id>` (tool `get_attachment`) for the full extracted text, or `threa attachments get <id> --url` (tool `get_attachment_download_url`) only when you need the raw bytes' URL. Query optional; omit it to browse the most recent attachments. `threa attachments download <id> [dest]` fetches the bytes to disk — a directory dest names the file after the attachment (`name (1).ext` on conflict), a file dest is written as given. `threa attachments upload <path> [--name f] [--type mime]` uploads a file and returns its id (files over 100 MB upload in parts); link it in a message as `[name](attachment:<id>)`.
- **Recent-first browsing**: `threa memos list` and `threa attachments list` (both take repeatable `--stream` and `--limit`) are shorthand for a query-less search — use them for "what's new here" instead of inventing a query.
- **`messages find-by-metadata`**: you want messages by a reference you stamped at send time, not by text. It is exact key/value AND-containment, the right tool for dedup and external-id lookup.

## Paging

Most lists return `{ data, hasMore, cursor }`. When `hasMore` is true, pass `cursor` back as the paging argument (`--after` for `streams list`, `users list` and `emoji list`, `--cursor` for `conversations list`) and repeat until `hasMore` is false. Three exceptions:

- `streams read` pages its messages by numeric message sequence. The messages envelope is `{ data, hasMore }` with no cursor. Walk pages with `--before` (older) or `--after` (newer), taking the boundary message's `sequence`. Pass at most one. Its member list (with `--members`) pages by cursor.
- `search` returns `{ data: [...] }` and is bounded by `--limit` and time filters rather than a cursor.
- `emoji list --most-used` returns `{ data: [...] }`, one page of at most `--limit` (200 max). It takes no `--after`.

## Any other API operation

The named commands cover the common work. For anything else in the public API, admin operations included (members, invitations, API keys, bots, integrations, audit), call the operation directly:

- `threa api --list <words>` (tool `api_search`) finds operations; every word must appear in the operationId, path, summary, tag or scopes. `--json` adds each one's params and body schema. It needs no key or network.
- `threa api <operationId> --path k=v --query k=v --data '<json>'` (tool `api_call` with `operation_id`, `path`, `query`, `body`) runs it and prints the JSON response. `--data @file` or `--data -` reads the body from a file or stdin; repeat `--query` with one key for an array.
- Every write carries an `Idempotency-Key`, reused on the client's own retries. To retry a write safely across separate invocations, pass your own `--idempotency-key` (tool `idempotency_key`).

## Human approval

Some operations (marked `approvalGated`, "may need approval" in `--list`) fail for a user key with 403 `APPROVAL_REQUIRED` and `details.approvalId`, and Threa posts an Approve/Deny card to the key's owner. Tell your human to approve it; no API call can.

- CLI: pass `--wait-approval` up front. It polls `getApproval` until the human answers, then retries the identical call with the token. Its output is `{ result, approval }`, where `approval` is `{ id, note }` when a human answered and `null` when the call needed no approval. Denied or expired ends with `APPROVAL_DENIED` / `APPROVAL_EXPIRED`, with the human's note in the message and `details.note`; call again to ask anew.
- Otherwise poll `threa api getApproval --path approvalId=<id>` (tool `api_call` with `operation_id: "getApproval"`) until `status` is `approved`, then repeat the identical call (same path, query and body) with `--approval <token>` (tool `approval_token`) within 10 minutes. The token shows once and works once.
- Once answered, `getApproval` returns the human's `note` (or `null`) on both approve and deny. Read it before acting and follow it: an approval may come with conditions, and a denial may say what to do instead.

## Missing scope

A key missing an operation's scope gets 403 `INSUFFICIENT_SCOPE`, and the error names the scopes in `details.requiredScopes`. Ask the key's owner to add them; retrying will not help. Keys pinned to an API version before 2026-12-14 still get 404 for a missing scope, so with an older key a 404 can mean the key lacks the scope (for example `memos:read` for memo lookups), not that the resource is gone. `threa api` calls always pin the bundled spec's version, so they get the 403.

## Link the human to the right screen

When a step needs a person in the Threa app, give them a link that opens the exact place instead of describing where to click: `<base URL>/go/<place>?workspace=<workspaceId>`, with the base URL and workspace id from `whoami`. For a missing scope on a user key, link `/go/settings/developer?workspace=…`, where the key's owner edits its scopes; a bot key's scopes are edited on the bot's page under `settings/bots`. Pick the settings tab that matches the job: `settings/members` for members and invitations, `settings/bots` for bots, `settings/integrations` for integrations. The full list of places is at https://threa.io/developers/app-links. An unknown place opens the workspace home.

## Pace bulk reads

The limit is 60 requests per minute for a user key and 300 for a bot key. The client already retries a 429, waiting the `Retry-After` the server sends (or 2s, 4s, 8s without one, and giving up at once when it asks for more than a minute), but that burns wall-clock time. When walking many pages or fanning out searches, keep well under the limit rather than sprinting into it. A 429 is the only automatically retried status; it is safe for any method because a rate-limited request never executed. Any other failure surfaces immediately, so handle transient errors yourself if a call matters.
