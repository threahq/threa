import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js"
import { ThreaApiClient } from "./api-client"
import { registerApiTools } from "./tools/api"
import type { ThreaConfig } from "./config"
import { RefResolver } from "./resolver"
import { sealedStreams } from "./sealed"
import { TokenStore } from "./token-store"
import { registerAttachmentTools } from "./tools/attachments"
import { registerConversationTools } from "./tools/conversations"
import { registerDelegationTools } from "./tools/delegations"
import { registerIdentityTools } from "./tools/identity"
import { registerDocTools } from "./tools/docs"
import { registerEmojiTools } from "./tools/emoji"
import { registerLabelTools } from "./tools/labels"
import { registerMemoTools } from "./tools/memos"
import { registerMessageTools } from "./tools/messages"
import { registerSearchTools } from "./tools/search"
import { registerStreamTools } from "./tools/streams"
import { registerUserTools } from "./tools/users"

const INSTRUCTIONS =
  "Threa MCP server. Wraps the Threa public REST API for one workspace, bound once from this server's " +
  "config — no tool takes a workspaceId. Authentication is a single API key. Tool results are JSON text in " +
  "the API's envelope: single resources under `data`, lists as { data, hasMore, cursor? } (feed `cursor` back " +
  "as the paging arg to continue); " +
  "failures come back as isError results carrying { code, message, hint?, details? }. A key missing a scope " +
  "gets 403 INSUFFICIENT_SCOPE with details.requiredScopes: ask your human to add them (keys pinned to an API " +
  "version before 2026-12-14 get 404 instead). Identifier args accept a raw id or a " +
  "sigil-prefixed slug: a stream arg takes a stream_ id or `#channel-slug` (your DM with a user by `@user-slug` " +
  "is not resolvable — the public API hides a DM's counterpart, so pass the DM's stream_ id), and user args " +
  "take a usr_/bot_ id or `@user-slug` (bots and personas are not queryable by slug). An unresolved ref fails " +
  "before any call with code UNRESOLVED_REF. Payloads are self-descriptive: message rows carry " +
  "author { id, type, name, slug? }, conversation participantIds are mirrored by a participants array with " +
  "name/slug, and stream members carry name/slug — so you rarely need a follow-up lookup. Start with `whoami` " +
  "to confirm the key and " +
  "identity. Read tools: list_streams and read_stream (one call returns a stream plus a page of its messages " +
  "by numeric sequence, and its members when include_members is set), list_users, list_conversations and " +
  "read_conversation (a conversation plus a page of its messages), and find_messages_by_metadata (exact " +
  "reference lookup). Search: one `search` tool with what = messages | memos | attachments — memos is GAM " +
  "(the knowledge extracted from this workspace's conversations), search it before asking a human; each " +
  "`what` accepts only its own filters. Write tools: send_message (markdown; optional conversation resume via " +
  "conversation_id or a new one via start_conversation; auto client_message_id for idempotent retries), " +
  "update_message / delete_message (only messages this key sent), and list_labels / apply_label / remove_label " +
  "(labels are private to the key actor and found-or-created by name). Docs: list_docs / read_doc / " +
  "create_doc / edit_doc — read a doc before editing it and copy each edit's `old` text exactly " +
  "from one block; a 409 means the text moved, so re-read and retry. comment_on_doc posts into a block's thread; move_doc rehosts a doc; check_doc_task ticks a task item by its text. Memory: recall_memos returns the few " +
  "memos relevant to a message you are about to answer (empty when nothing is), get_memo traces a " +
  "memo to its source messages. Attachments: get_attachment (metadata plus extracted text), " +
  "get_attachment_download_url (short-lived signed URL for the raw bytes). Delegations: close the loop on a " +
  "delegated task with list_delegations (the open queue; since filters availability changes) → get_delegation (inspect brief/context without claim secrets) → " +
  "claim_delegation (returns a claim token shown once and persisted to ~/.threa/state.json; 15-min TTL) → optional " +
  "update_delegation while working (status_note reports progress and renews the claim, no note is a pure heartbeat) → " +
  "finish_delegation (outcome complete or fail) or release_delegation for controlled stop. Historical expired tasks are not listed but can be inspected and claimed directly by id. " +
  "A completed result is posted in the thread anchored on the delegation card and enters the normal message pipeline, so workspace memory can capture it. Lifecycle tools reuse the " +
  "stored token; pass claim_token to override or to recover on another machine. request_delegation_access " +
  "is bot-key only. End-to-end-encrypted streams: read_stream and send_message open and seal bodies with the " +
  "key this machine holds, so they read and write like any other stream; when no key is held here they say " +
  "so rather than returning the placeholder the server stores. Anything else in the public API, admin " +
  "operations included: api_search finds the operation, api_call runs it. A gated call fails with " +
  "APPROVAL_REQUIRED and an approvalId; ask your human to approve the card in Threa, poll getApproval through " +
  "api_call, then repeat the identical call with approval_token."

export interface ThreaMcpServerDeps {
  tokenStore?: TokenStore
}

export function createThreaMcpServer(config: ThreaConfig, deps: ThreaMcpServerDeps = {}): McpServer {
  const server = new McpServer({ name: "threa", version: "0.1.0" }, { instructions: INSTRUCTIONS })
  const client = new ThreaApiClient({
    baseUrl: config.baseUrl,
    workspaceId: config.workspaceId,
    apiKey: config.apiKey,
  })
  const resolver = new RefResolver({ client })
  const tokenStore = deps.tokenStore ?? new TokenStore()
  const sealed = sealedStreams({
    client,
    config,
    choice: {
      ...(config.keyStore === undefined ? {} : { requested: config.keyStore }),
      ...(config.keyDir === undefined ? {} : { dir: config.keyDir }),
    },
  })

  registerIdentityTools(server, client, config)
  registerStreamTools(server, client, resolver, sealed)
  registerUserTools(server, client)
  registerEmojiTools(server, client)
  registerMessageTools(server, client, resolver, sealed)
  registerSearchTools(server, client, resolver)
  registerConversationTools(server, client, resolver)
  registerLabelTools(server, client, resolver)
  registerDocTools(server, client, resolver)
  registerMemoTools(server, client)
  registerAttachmentTools(server, client)
  registerDelegationTools(server, client, tokenStore, config.workspaceId)
  registerApiTools(server, client)

  return server
}
