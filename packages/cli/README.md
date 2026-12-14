# @threahq/cli

`threa` is a command-line client for one Threa workspace. It wraps Threa's public REST API so any local agent or script gets workspace access with one API key: read and search streams, users, messages, conversations, memos, and attachments; send, edit, and delete messages; upload attachments; manage labels; and run the delegation lifecycle end to end.

It is one package with two heads. The command-line interface is the primary head. The same core is also served over the Model Context Protocol with `threa mcp serve`, so an MCP client such as Claude Code can call the same operations as tools. Both heads bind to one workspace and one API key from config, so no command and no tool takes a workspace id. There are no WebSockets; every call goes to `<baseUrl>/api/v1/workspaces/{workspaceId}/…`.

## Install

The CLI needs Node.js 22.13 or newer. Install it globally to put `threa` on your PATH:

```bash
npm install -g @threahq/cli
threa whoami
```

Or run it without installing: `npx -y @threahq/cli whoami`. Update with `npm install -g @threahq/cli@latest`.

The package also installs a second command, `memory`, a client for memos only. See [The memory command](#the-memory-command). A third, `cli`, is an alias of `threa`: npm needs a bin named after the package to know what `npx @threahq/cli` runs.

From a checkout of this repository it also runs in place under [Bun](https://bun.sh): `bun /abs/path/to/threa/packages/cli/src/cli.ts whoami`.

## Configuration

Config resolves from environment variables and an optional JSON file. Environment variables win over `~/.threa/config.json`. A file named by `THREA_CONFIG` wins over the environment instead, so a runtime that points the CLI at its bot's config cannot be overridden by a `THREA_API_KEY` inherited from a shell; the environment only fills keys that file leaves out.

| Setting      | Env var              | File key      | Required | Default                |
| ------------ | -------------------- | ------------- | -------- | ---------------------- |
| API key      | `THREA_API_KEY`      | `apiKey`      | yes      | none                   |
| Workspace id | `THREA_WORKSPACE_ID` | `workspaceId` | yes      | none                   |
| Base URL     | `THREA_BASE_URL`     | `baseUrl`     | no       | `https://app.threa.io` |
| Principal    | `THREA_PRINCIPAL`    | `principal`   | no       | none (no assertion)    |

The JSON file is read from `THREA_CONFIG` if set, otherwise from `~/.threa/config.json` if it exists (a legacy `~/.threa/mcp.json` is still read, with a hint to rename it). Shape:

```json
{
  "apiKey": "threa_uk_…",
  "workspaceId": "ws_…",
  "baseUrl": "https://app.threa.io",
  "principal": "bot"
}
```

`principal` is `"bot"` or `"user"`. When it is set, the CLI calls `/me` at startup (both the command head and `mcp serve`) and refuses to run when the key's kind differs from the declaration, so a runtime configured to act as its bot can never fall back to a human's key. Without it nothing is asserted.

If `THREA_API_KEY` or `THREA_WORKSPACE_ID` cannot be resolved from either source, the CLI exits with an actionable error naming the missing variable. The API key is never logged.

## Output and exit codes

The CLI prints concise human-readable text by default, piped or not. `-o json` (or `--json`) switches to pretty JSON, and the flag works anywhere in the argv (`threa --json streams list` == `threa streams list --json`). A config-file `"output": "json"` sets the default; an explicit flag wins. Errors always go to stderr as one JSON object `{ code, message, hint? }`.

Exit codes:

- `0` success
- `1` API or tool error (the stderr object carries the API `code`, a `hint` when there is a next step, and the API's `details`, such as `requiredScopes` on 403 `INSUFFICIENT_SCOPE`)
- `2` usage error (unknown command or flag, missing argument); the command's usage line goes to stderr

Run `threa --help` for the command list and `threa <command> --help` for a command's flags. The help output is complete enough to operate a command from it alone.

## Command catalog

Commands are grouped by noun, with a verb subcommand under each noun (the `gh`/`railway` pattern). Every noun requires a subcommand; `threa <noun>` alone (and `threa <noun> --help`) lists that noun's verbs. There are no aliases. `whoami`, `search`, `api`, `skill`, and `mcp` are top-level.

```bash
threa whoami                                        # authenticated principal, api version, binding
threa streams list --type channel --query eng       # list accessible streams (page with --after)
threa streams read #eng --members --limit 20        # a stream plus a page of its messages
threa streams archive stream_abc                     # archive a stream; unarchive reopens it
threa streams list --archived                       # include archived streams, marked [archived]
threa users list --query alice                      # workspace users
threa emoji list --type custom --query party        # the workspace's emoji (--type all|native|custom)
threa emoji list --most-used --limit 10             # the emoji the key owner uses most (user keys only)
threa search "deploy plan" --what messages          # search messages (--semantic, --exact, --type)
threa search "" --what memos --knowledge-type decision   # browse workspace memory (empty query allowed)
threa search invoice --what attachments             # search attachments by name or extracted text
threa conversations list --stream #eng --status active
threa conversations list --stream stream_abc --archived   # include conversations in archived streams
threa conversations read conv_123 --limit 50
threa messages find-by-metadata github.pr=org/repo#42 --stream #eng
threa memos list --stream #eng                      # browse recent memos, newest first
threa memos list --mine                             # action items you owe (personal key only)
threa memos get memo_123
threa attachments list --stream #eng                # browse recent attachments, newest first
threa attachments get att_123 --url                 # --url returns a short-lived signed download URL
threa attachments download att_123 ./               # download bytes; dir dest names it after the file
threa attachments upload ./report.csv               # upload a file; reference it as [report.csv](attachment:<id>); files over 100 MB upload in parts and need about 1 Mbit/s of upload speed or more; slower links time out
threa docs list --query roadmap                     # docs across the workspace by title: id, title, seq, host
threa docs list #eng                                # only the docs one stream hosts
threa docs read stream_abc                            # whole doc as markdown with <!-- blk_… --> markers
threa skill print                                   # print the threa-cli agent skill to stdout

# writes
threa messages send #eng "Deploy is green"          # post markdown (content `-` reads stdin)
threa messages send #eng - --new-conversation < notes.md # open a conversation from piped content
threa messages send #eng "reply" --conversation conv_123 --metadata run=42
threa messages edit msg_123 "corrected text"
threa messages delete msg_123
threa labels list
threa labels add urgent #eng --color '#ff0000' --emoji 🔥
threa labels remove urgent #eng
threa docs create #eng --title Plan --body - --reason "start the plan" < plan.md
threa docs edit stream_abc --reason "fix date" --old "May 3" --new "May 4" --block blk_abc   # --old/--new repeat, pair by position; a value starting with - needs --old="- item"
threa docs check stream_abc --item "Ship it" --reason "shipped"   # --uncheck clears it; --nth N / --block pick among duplicates
threa docs comment stream_abc --block blk_abc --body "Is May 4 confirmed?"   # posts in the block's thread, starting it on the first comment
threa docs move stream_abc --to #design   # creator or workspace admin only

# delegations
threa delegations list --since 2026-07-16T00:00:00Z # availability changed after this time
threa delegations get dlg_123                       # inspect before accepting
threa delegations claim dlg_123 --label "Kris's MacBook / Claude Code" --idempotency-key run-abc123
threa delegations update dlg_123                    # manual heartbeat; --note also reports progress
threa delegations release dlg_123                   # controlled stop: return it to the open queue
threa delegations finish dlg_123 --outcome complete --result - < report.md
threa delegations finish dlg_123 --outcome fail --error "build broke"
threa delegations request-access dlg_123            # bot-key only

# end-to-end encryption (your own key, on this machine)
threa e2e unlock                                    # passphrase at the prompt, or piped on stdin
threa e2e unlock --key-store file --key-dir ./keys  # keep it in a 0600 file instead of the OS keychain
threa e2e status                                    # what this machine holds, and whether it is current
threa e2e lock                                      # forget the key here
threa streams read stream_abc                       # a sealed stream opens with that key
threa messages send stream_abc "ship it"            # sealed here; the plaintext never leaves

# any public API operation, admin ones included
threa api --list invitations                        # find operations (no key or network); --json adds params and body schemas
threa api getApproval --path approvalId=dec_123     # path params with --path, query with --query k=v
threa api createInvitations --data '{"emails":["a@example.com"],"role":"admin"}' --wait-approval

# mcp head
threa mcp serve
```

`threa api <operationId>` calls any operation in the public API from the OpenAPI spec bundled with the CLI, pins that spec's API version, and prints the JSON response. `--data` takes the JSON body inline, as `@file`, or `-` for stdin. Every write carries an `Idempotency-Key`, reused when the client retries a 429; pass `--idempotency-key` to reuse one across invocations. An operation that needs a human's approval fails for a user key with 403 `APPROVAL_REQUIRED` and `details.approvalId`, and Threa posts an Approve/Deny card to the key's owner. `--wait-approval` polls `getApproval` until they answer, then retries the identical call with the one-time token. Without it, poll `threa api getApproval --path approvalId=<id>` yourself and rerun the identical command with `--approval <token>`. Uploads and downloads go through `threa attachments`. `threa api`, `api_search` and `api_call` ship from `@threahq/cli` 0.5.0.

Any stream argument (`streams read`, `messages send`, `labels add`, `labels remove`, `docs list`, `docs create`, `docs move --to`, `search --stream`, `conversations list --stream`, `messages find-by-metadata --stream`) accepts a `stream_…` id or a `#channel-slug`. An `@user-slug` is not resolvable as a stream (a DM hides its counterpart on the wire); pass the DM's `stream_…` id. A ref that matches nothing or is ambiguous fails before any API call with code `UNRESOLVED_REF`.

An archived stream stays readable to any key that could read it before. `streams read`, `conversations read`, and `search` work on it and on any thread under it; a send, edit, or delete there fails with code `STREAM_READ_ONLY`. By default `streams list` leaves out archived streams and their threads, and `conversations list` leaves out the conversations in those streams. With `--archived`, both commands include those rows, which print `[archived]` and carry `archived: true` in JSON. A `#channel-slug` does not resolve an archived channel (the ref fails with `UNRESOLVED_REF`), so pass the `stream_…` id that `streams list --archived` shows.

`messages send` and `messages edit` take content as an argument; `messages send` reads stdin when the content argument is `-`. `delegations finish --result -` also reads the result markdown from stdin.

Once a key is unlocked, `streams read` and `messages send` work on an end-to-end-encrypted stream (a scratchpad or one of its threads) the same way they do on a plaintext one. A read opens each body locally, so what prints is the message rather than the opaque placeholder the server stores; a body sealed to a key generation you were never wrapped to keeps a null `content` and says why, costing you that row and not the page. A send checks the stream first and seals the body under the stream key before anything leaves the machine — the plaintext is never posted, not even once to be rejected. Both take `--key-store` and `--key-dir`. With no key unlocked here, each fails and names `threa e2e unlock` instead of falling back to plaintext. A sealed stream carries no `--metadata` and no conversation: both would travel in the clear, so they are refused rather than dropped.

`e2e unlock` fetches the encrypted bundle holding your identity key, opens it with your passphrase, and files the key where the bot runtimes keep theirs: the OS keychain by default (macOS Keychain, or the freedesktop Secret Service through `secret-tool`). `--key-store file` puts it in a 0600 file under `~/.threa/e2e-keys` instead, or `THREA_E2E_KEY_DIR` when that is set. The passphrase is read from the terminal without echo, or from stdin when one is piped; it never leaves the machine, and neither does the key. Where the key lands is an explicit choice — an unavailable OS keychain is an error naming both options, never a quiet move to disk. Run `unlock` again after changing your passphrase or rotating the key; `status` is what tells you the two have drifted apart.

## Delegation state file

Claim tokens persist to `~/.threa/state.json` (mode 0600), keyed by workspace and delegation, and are written atomically. `threa delegations claim` prints the token once and stores it. `delegations update`, `delegations finish`, and `delegations release` reuse the stored token across invocations. Successful finish clears the token. Successful release clears only the matching stored token and preserves a replacement token; failed or ambiguous requests preserve it. Pass `--claim-token` to override the stored token or recover it on another machine. The MCP head uses the same store, so a claim from one head is usable from the other. Set `THREA_STATE_FILE` to override the path. A corrupt state file logs one warning to stderr and starts empty. A failed write surfaces as a delegation-command error.

## MCP head

### Agent skill

`threa skill install` copies the `threa-cli` skill into `~/.claude/skills/threa-cli/`, so Claude Code sessions in any project on this machine load it on demand. The skill teaches ref forms, the JSON output and exit-code contract, search selection, and the delegation loop. Re-run after pulling a newer checkout. The in-repo copy at `.agents/skills/threa-cli/SKILL.md` is the source of truth. `threa skill print` writes the same markdown to stdout for any other destination.

### The two Threa MCP servers (do not confuse the sends)

A Claude Code session bridged through the remote-control channel also has the channel server `threa-channel` (from `extensions/claude-code-remote`) whose `send` and `reply` tools carry channel invocation ids; `reply` is what closes a channel request. This package's server registers as `threa` and its `send_message` posts a plain message as the API key's identity. It never closes a channel request. In a bridged session, answer channel events with the channel's `reply`; use `threa messages send` / `send_message` for everything else.

`threa mcp serve` runs the same operations as MCP tools over stdio, for an MCP client such as Claude Code.

Register it persistently for the current project:

```bash
claude mcp add threa --scope local \
  --env THREA_API_KEY=threa_uk_… \
  --env THREA_WORKSPACE_ID=ws_… \
  -- threa mcp serve
```

Claude Code maps every worktree of a repo to the same project entry, so a persisted local-scope registration from one worktree repoints the others the next time they start. If you run more than one worktree, prefer a session-scoped registration passed at launch (`claude --mcp-config <path>`):

```json
{
  "mcpServers": {
    "threa": {
      "type": "stdio",
      "command": "threa",
      "args": ["mcp", "serve"],
      "env": {
        "THREA_API_KEY": "threa_uk_…",
        "THREA_WORKSPACE_ID": "ws_…",
        "THREA_BASE_URL": "https://app.threa.io"
      }
    }
  }
}
```

The MCP tools mirror the commands: `whoami`, `list_streams`, `read_stream`, `list_users`, `list_emoji`, `search`, `list_conversations`, `read_conversation`, `find_messages_by_metadata`, `send_message`, `update_message`, `delete_message`, `list_labels`, `apply_label`, `remove_label`, `list_docs`, `read_doc`, `create_doc`, `edit_doc`, `check_doc_task`, `comment_on_doc`, `move_doc`, `get_memo`, `get_attachment`, `get_attachment_download_url`, `list_delegations`, `get_delegation`, `claim_delegation`, `release_delegation`, `update_delegation`, `finish_delegation`, `request_delegation_access`. `api_search` and `api_call` reach every other public API operation the way `threa api` does; `api_call` returns `APPROVAL_REQUIRED` with the `approvalId` instead of waiting, and takes the token as `approval_token` on the retry. Tool results are JSON in the API envelope. Failures return `isError` with `{ code, message, hint?, details? }`.

## The memory command

`memory` reads a team's memory and nothing else. A memo is a decision, learning, procedure, action item or other piece of knowledge captured from the team's conversations, and it cites the source messages it came from. `memory` searches, lists and recalls memos and shows those sources. On the memory service it also searches the messages themselves, lists the channels memory can read, and switches memory on or off for one. It has no streams, sending, delegations or attachments.

It works against two services that serve the same paths and response shapes: the standalone memory service (`apps/memory` in this repository) with a `mem_pk_` personal key, and Threa itself with a `threa_uk_` key that has `memos:read`. On the memory service, each source message carries a `permalink` back to the original message (null when the source gave none).

`memory` ships from `@threahq/cli` 0.4.0, `memory messages` from 0.4.1, and `memory skill install` from 0.4.2. To run a newer version than npm has, use a checkout: `bun packages/cli/src/memory-cli.ts <command>`.

### Configuration

| Setting      | Env var               | File key      |
| ------------ | --------------------- | ------------- |
| Base URL     | `MEMORY_BASE_URL`     | `baseUrl`     |
| API key      | `MEMORY_API_KEY`      | `apiKey`      |
| Workspace id | `MEMORY_WORKSPACE_ID` | `workspaceId` |

All three are required. Each comes from its environment variable, else from the config file: the file named by `MEMORY_CONFIG`, else `~/.threa/memory.json`.

```json
{
  "baseUrl": "https://memory.example.com",
  "apiKey": "mem_pk_…",
  "workspaceId": "ws_…"
}
```

The file holds an API key, so `memory` refuses to read it when the group or other users can (fix with `chmod 600 ~/.threa/memory.json`), except on Windows, which has no such mode bits. The base URL must use `https://`; `http://` is accepted only for localhost, such as `http://localhost:3030` for a memory service on your machine. A missing setting, an unreadable file or an unsafe URL exits with code 2 and names the problem.

### Sign in

On a memory service with sign-in turned on, `memory connect` writes the config file for you:

```bash
memory connect --url https://memory.example.com
```

It prints a link and a code to stderr. Open the link, check the page shows the same code, and sign in (on a Slack-fed service, with Slack). The command waits until the sign-in finishes, then writes `baseUrl`, `apiKey` and `workspaceId` to the config file with mode 0600, replacing what was there, and revokes the key the file held before; a revocation that fails is a warning on stderr. If `MEMORY_BASE_URL`, `MEMORY_API_KEY` or `MEMORY_WORKSPACE_ID` is set, it warns that the variable overrides the file just written. `--url` is the service's origin with no path. The command refuses a key the service says belongs to another address. It exits 1 if the code expires (after 15 minutes), the sign-in is refused, or the service answers with an error. With `--json`, stdout carries only `{ baseUrl, workspaceId, userId, configPath }`, never the key.

### Commands

```bash
memory whoami                                          # who the key belongs to, and the binding
memory search "offsite budget"                         # search by meaning
memory search "forty units" --exact                    # a literal phrase
memory list --knowledge-type decision --after 2026-03-01T00:00:00Z   # recent memos, newest first
memory list --mine                                     # action items you owe
memory get memo_123                                    # one memo with its source messages and links
memory recall "what is the offsite budget?"            # the few memos that help answer a question
memory messages "offsite budget"                       # the messages themselves, with links to open them
memory messages "forty units" --exact --type channel   # a literal substring, in channels only
memory conversations list --stream stream_123          # conversations in a channel and its threads
memory conversations read conv_123                     # one conversation with its messages and links
memory channels                                        # channels and DMs you can access, with memory on or off
memory channels off "#partners"                        # pause memory for a channel
memory channels on stream_123                          # let memory read it again
memory mcp serve                                       # the MCP server, on stdio
memory connect --url https://memory.example.com        # sign in and save a key for this machine
memory skill install                                   # install the memory-cli agent skill into ~/.claude/skills
```

`search` and `list` take the same filters: `--knowledge-type` and `--memo-type` (repeatable), `--tag` (repeatable), `--before` and `--after` (ISO-8601, matched against when the source messages were posted), `--limit` (up to 100, default 20), `--exact` and `--mine`. `list` is a search without a query. Output and exit codes are the same as `threa`: text by default, `--json` for the service's response unchanged, and exit 0 on success, 1 on an API error, 2 on a usage or config error. A memo you cannot read is a 404, the same as one that does not exist.

An action item memo carries `ownerUserId`, the participant who owes the work, and `dueAt`, an ISO-8601 due date. Each is set only when the conversation made it clear, and is null otherwise and on every other kind of memo. `--mine` keeps only the action items owed by the key's user, looked up through `whoami`, in channels you can read. Text output adds `owner:` and `due:` to an action item's line, with the owner's name: `memory` takes it from the `owner` the service returns, `threa` from the workspace's users. The `threa` equivalents are `threa memos list --mine` and `threa search --what memos --mine`, and the MCP tools take `mine: true`. A bot key has no user, so `--mine` with one exits 1 with `INVALID_ARGUMENT`.

`memory messages <query>` searches the messages in every channel, DM and thread you can read, by their words and by meaning. Memos are what memory captured from those messages; use `memory messages` to find what was actually said. Text output shows each hit once, ranked: its id, when it was posted, the channel (for a thread reply, the channel and `thread`), the author, the text, the conversation's id and topic when the hit belongs to one, and on its own line the permalink that opens the message in its source, when the source gave one. Memos related to the query follow under `memos:`.

`memory messages` flags: `--exact` matches the query as a literal substring; `--phrase` (repeatable) is a literal phrase every hit must contain; `--from` takes an author's user id; `--type` (repeatable) is a stream type such as `channel`, `dm` or `thread`; `--before` and `--after` take ISO-8601 dates; `--limit` is up to 100, default 20. `--deep` also searches rewordings of the query, and `--refine` (repeatable) narrows the answer with an instruction such as "only the final decision"; both call a model.

When the service could not search by meaning, because the AI budget for the day is spent or the query could not be embedded, the first line says the answer is keyword only and why. A refine that failed says so on the next line. `--json` prints the service's answer unchanged: `{ results, clusters, memos, refine, semantic }`, where each hit carries `authorName`, `stream`, `rootStream` and `permalink`. This command needs the memory service; against Threa, use `threa search --what messages`.

`memory conversations list` shows the conversations memory grouped messages into, newest activity first: id, status, message count, last activity, channel and topic. `--stream` keeps one channel and its threads (a thread id narrows to its channel), `--limit` is up to 100, default 50, and `--cursor` takes the value a previous page printed. `memory conversations read <id>` shows one conversation with its first 100 messages, oldest first, each with its author and permalink. A conversation you cannot read is a 404, the same as one that does not exist.

`memory channels` lists every channel, DM and group DM you have access to: its id, memory state (`on` or `off`), kind, name (the other members for a DM), and `external` for one shared with another organization. `--off` and `--on` filter the list. `memory channels on <ref>` and `memory channels off <ref>` switch one for the whole workspace. `<ref>` is a channel id or its exact name, with or without a leading `#`; an id is matched before names. A name two channels share exits 2 and lists both with their ids; a ref matching nothing exits 1. Off pauses memory for a channel: new messages are not read or extracted while it is off, and what memory already captured stays. Turning it on again reads what was posted meanwhile. These commands need the memory service: Threa has its own memory setting on each stream.

### MCP

`memory mcp serve` exposes seven tools: `search_memos`, `search_messages`, `get_memo`, `recall_memos`, `list_conversations`, `read_conversation` and `whoami`. `search_messages` takes the same inputs as `memory messages` and returns the same answer as its `--json`; `read_conversation` opens the conversation a hit's cluster names. To give an agent memory without installing anything globally:

```json
{
  "mcpServers": {
    "memory": {
      "type": "stdio",
      "command": "npx",
      "args": ["-y", "-p", "@threahq/cli", "memory", "mcp", "serve"],
      "env": {
        "MEMORY_BASE_URL": "https://memory.example.com",
        "MEMORY_API_KEY": "mem_pk_…",
        "MEMORY_WORKSPACE_ID": "ws_…"
      }
    }
  }
}
```

With Claude Code:

```bash
claude mcp add memory \
  --env MEMORY_BASE_URL=https://memory.example.com \
  --env MEMORY_API_KEY=mem_pk_… \
  --env MEMORY_WORKSPACE_ID=ws_… \
  -- npx -y -p @threahq/cli memory mcp serve
```

## Keys

Mint an API key in the Threa app. The key prefix decides the identity you act as, and the key is bound to one workspace (a mismatched workspace id returns 403).

- **`threa_uk_` personal access key.** Acts as you, carrying your identity and your access, so it can never do more than you can. Messages it sends are attributed to you and flagged as sent via the API.
- **`threa_bk_` bot key.** Acts as the bot, with the bot's own identity and access. A personal bot is one you own (your local agent); a workspace bot is a shared, admin-created identity such as a CI poster. Only a bot key can call `request-access` / `request_delegation_access`.

The scopes on the key decide which areas work. A key without a scope gets **403 INSUFFICIENT_SCOPE**, with the scopes the operation needs in `details.requiredScopes`. Keys pinned to an API version before 2026-12-14 get **404 NOT_FOUND** instead, so for them a 404 can mean the resource does not exist or that the key lacks the required scope. `threa api` pins the bundled spec's version, so it always gets the 403.

### Scopes by area

| Scope               | Unlocks                                                                                                              |
| ------------------- | -------------------------------------------------------------------------------------------------------------------- |
| (none)              | `whoami`                                                                                                             |
| `streams:read`      | `streams list`, `streams read` (stream and member legs)                                                              |
| `streams:write`     | `streams archive`, `streams unarchive`                                                                               |
| `users:read`        | `users list`                                                                                                         |
| `messages:read`     | `streams read` (messages leg), `conversations read`, `conversations list`, `messages find-by-metadata`, `emoji list` |
| `messages:search`   | `search --what messages`                                                                                             |
| `messages:write`    | `messages send`, `messages edit`, `messages delete`, `docs comment`                                                  |
| `memos:read`        | `search --what memos`, `memos list`, `memos get`                                                                     |
| `attachments:read`  | `search --what attachments`, `attachments list`, `attachments get`, `attachments download`                           |
| `attachments:write` | `attachments upload`                                                                                                 |
| `labels:read`       | `labels list`                                                                                                        |
| `labels:write`      | `labels add`, `labels remove`                                                                                        |
| `docs:read`         | `docs list`, `docs read`, `docs check`, `docs comment`                                                               |
| `docs:write`        | `docs create`, `docs edit`, `docs check`, `docs move`                                                                |
| `delegations:read`  | `delegations list`, `delegations get`                                                                                |
| `delegations:write` | `delegations claim`, `delegations release`, `delegations update`, `delegations finish`, `delegations request-access` |

## Rate limits

The API allows 60 requests per minute per key and 600 per minute per workspace, over 60-second windows. On a 429 the client retries up to three times, waiting the server's `Retry-After` (or 2s, 4s, 8s when it sends none), and surfaces the rate-limit error at once when `Retry-After` asks for more than a minute. A 429 is the only automatically retried status; it is safe for any method because a rate-limited request never executed server-side. Every other failure surfaces immediately. Pace bulk reads accordingly.
