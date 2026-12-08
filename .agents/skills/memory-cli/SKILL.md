---
name: memory-cli
description: >-
  Use when working with a team's memory through the `memory` command (from `@threahq/cli`, or
  `bun packages/cli/src/memory-cli.ts` in a checkout) or its MCP tools (search_memos, search_messages,
  get_memo, recall_memos, list_conversations, read_conversation, whoami): answering "what did we decide /
  how do we do X / who owes what" from memos, finding what was said in a channel, reading a conversation,
  or switching memory on or off for a channel. Covers config and sign-in, search vs recall, JSON output and
  exit codes, the 404-may-mean-no-access rule, and rate limits.
---

# Using the memory command

`memory` reads one workspace's memory: memos (decisions, learnings, procedures, action items and other knowledge captured from conversations, each citing its source messages), and on the standalone memory service also the messages, conversations and channels themselves. It posts no messages. One key, one workspace, bound at startup; no command takes a workspace id.

It talks to two services with the same paths and shapes: the memory service (`apps/memory`) with a `mem_pk_` key, or Threa with a `threa_uk_` key that has `memos:read`. `memory messages` and `memory channels` need the memory service.

## Start with `whoami`

Run `memory whoami` (tool `whoami`) first. It confirms the key works and prints the user, base URL and workspace you are bound to.

## Configuration

Three settings, all required: `MEMORY_BASE_URL`, `MEMORY_API_KEY`, `MEMORY_WORKSPACE_ID`. Each env var wins over the config file, which is the file named by `MEMORY_CONFIG`, else `~/.threa/memory.json` (keys `baseUrl`, `apiKey`, `workspaceId`). It holds the key, so `memory` refuses it when group or others can read it (`chmod 600`). The base URL must be `https://`, except `http://localhost`.

On a service with sign-in turned on, `memory connect --url https://memory.example.com` writes the file for you. It prints a link and a code to stderr and waits until the person signs in in the browser (the code expires after 15 minutes), so hand the link to the person and keep the command running. It replaces the saved key and revokes the old one, and warns when a `MEMORY_*` env var will override what it wrote.

A missing setting, an unreadable file or an unsafe URL exits 2 and names the problem.

## Search memory before asking a person

When the question is "what did we decide", "how do we do X", "why is it this way" or "who owes what", search memos before you ask someone or guess.

- `memory search "<idea>"` (tool `search_memos`) matches by meaning. Pass the idea even when you do not know the wording.
- `--exact` matches a literal phrase.
- Filters, shared with `list`: `--knowledge-type` and `--memo-type` (repeatable), `--tag` (repeatable), `--before`/`--after` (ISO-8601, when the source messages were posted), `--limit` (up to 100, default 20).
- `--mine` keeps only the action items the key's user owes. Action items carry `ownerUserId` and `dueAt` when the conversation made them clear. A bot key has no user and gets `INVALID_ARGUMENT`.
- `memory list` (tool `search_memos` with no query) browses the most recent memos, newest first. Use it for "what's new" instead of inventing a query.
- `memory get <memo_id>` (tool `get_memo`) returns one memo with the source messages it was captured from, each with a `permalink` to the original when the source gave one. Use it to cite or verify a memo.

## Recall vs search

`memory recall "<message>"` (tool `recall_memos`) takes the question or message you are about to answer and returns at most 5 memos a model judged relevant, or nothing. It runs a model on every call: recall once per message you answer, and use `search` to explore.

## Messages and conversations

Memos are what memory extracted; messages are the raw record. Use these to find what was actually said.

- `memory messages "<query>"` (tool `search_messages`) searches every channel, DM and thread you can read, by words and by meaning. Each hit names its author and channel, its conversation when it has one, and its permalink. Related memos follow.
- Flags: `--exact` (literal substring), `--phrase` (repeatable, every hit must contain it), `--from <user id>`, `--type` (repeatable, a stream type such as `channel`, `dm` or `thread`), `--before`/`--after`, `--limit` (up to 100, default 20). `--deep` (searches rewordings) and `--refine "<instruction>"` both call a model; use them only when a plain search falls short.
- When the first line says "keyword only", the AI budget for the day is spent or the query could not be embedded, so nothing matched by meaning. Rephrase with the literal words you expect.
- `memory conversations list` (tool `list_conversations`) lists conversations, newest activity first. `--stream <id>` keeps one channel and its threads; page with `--cursor <value>` from the previous page. `--limit` is up to 100, default 50.
- `memory conversations read <conv_id>` (tool `read_conversation`) shows one conversation with its first 100 messages, oldest first.

## Channels and their memory state

`memory channels` lists the channels, DMs and group DMs you can access, each `on` or `off`; `--on` or `--off` filters. `memory channels off <ref>` and `memory channels on <ref>` switch one, where `<ref>` is a channel id or its exact name, with or without `#`.

- Off pauses memory: new messages are not read while it is off, and memos already captured stay.
- Turning it on again reads what was posted meanwhile.
- A switch applies to everyone in the workspace. Ask the person before you switch a channel.
- A name two channels share exits 2 and lists both ids; a ref matching nothing exits 1 with `UNRESOLVED_REF`.

## Output and errors

- Text by default, even when piped. Pass `-o json` or `--json` (any position) to parse; JSON is the service's response unchanged.
- Exit `0` success, `1` API or tool error, `2` usage or config error. On `1` and `2`, stderr carries one JSON object: `{ code, message, hint? }`.
- `memory <command> --help` lists a command's flags.

## 404 can mean no access

A memo, conversation or channel you cannot read returns 404, the same as one that does not exist. Memos are returned only when you can read every channel they came from, so a memo from a private channel you are not a member of is a 404. Before concluding something is gone, consider that the key's user may lack access. Against Threa, a 404 can also mean the key lacks a scope such as `memos:read`.

## Rate limits

The memory service allows 30 requests a minute per person, across every workspace route, because searches and recalls spend model calls. The client retries a 429 after 2s, 4s and 8s, then fails with a hint saying it was rate limited. Pace bulk reads well under the limit.

## MCP

`memory mcp serve` serves the seven tools named above over MCP on stdio; channel listing and switching are CLI only. Use it when the agent has no shell. It reads the same env vars and config file. For an MCP client config, `memory mcp --help` prints a `claude mcp add` line.
