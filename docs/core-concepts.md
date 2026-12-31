# Core Concepts

The domain vocabulary. Values and per-type behavior live in `packages/types/src/constants.ts`.

## Streams

Everything that holds messages is a stream (`STREAM_TYPES`, behavior per type in the same file):

- **scratchpad**: private to its owner; the entry point for solo use, auto-named from its first message.
- **channel**: a team space with a unique slug per workspace; `public`, `guest_public` or `private` (`Visibilities`).
- **dm**: exactly two people, created lazily on the first message, named for the other person.
- **thread**: a nested discussion under any stream, nesting without limit. It points at its parent and at its root, the nearest non-thread ancestor.
- **aside**: a private side conversation nested in a stream; in the sidebar it behaves like a thread, elsewhere it is unlisted, and shown as a scratchpad to anyone who can't see it.
- **system**: a read-only stream Threa writes to.
- **doc**: a markdown document, hosted by a stream or top-level.

**Membership is not access, and neither is read state.** `stream_members` (keyed by `MemberId`) records participation. Access resolves through the root stream's visibility and membership: a thread has no access of its own (INV-62). The per-user unread watermark lives only in `stream_read_state`. Bots are never members; their standing on a stream is a `bot_channel_access` grant. A hosted doc has no member list of its own: its host governs who reads it.

## Memory (GAM)

- A **memo** is extracted knowledge that points back at its sources (`source_message_ids`) instead of copying them. It is either a message memo or a conversation memo (`MEMO_TYPES`) and carries a knowledge type (`KNOWLEDGE_TYPES`: decision, learning, procedure, context, reference, action_item).
- A **conversation** is the group of messages GAM clusters into one topic. Memos are extracted per conversation, debounced per stream, and their capture shows up in the source stream (INV-69).
- The engine is `packages/memory`; models and prompts sit beside each component in its `config.ts`.

## Agents

- A **persona** is an AI agent, managed by the system, a workspace or a user (`PERSONA_MANAGED_BY`). The built-in Ariadne is code config (`BUILT_IN_AGENTS`), not a row users create.
- Personas run as a stream's **companion** or when mentioned (`@slug`). Sessions are minutes-bounded (INV-65); longer work becomes a scheduled follow-up or a delegation to the user's local agent.
- A **subagent** is a thread pinned to a stronger model, started with `start_subagent`, closed with `report_back`, tracked in `subagent_runs`. One may be live per root stream, and a subagent can't start another.
- A **bot** is an API-key actor (often a user's local agent) that posts as itself.
