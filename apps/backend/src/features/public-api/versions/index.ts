import { HttpError } from "@threahq/backend-common"
import { isMessageId } from "@threahq/record"
import { KnowledgeTypes, Visibilities } from "@threahq/types"
import type { OperationId } from "../routes"
import { API_VERSIONS, CURRENT_API_VERSION, type ApiVersion, type OpenApiSpec, type VersionChange } from "./types"

const STREAM_ANCHOR_OPERATIONS = new Set<OperationId>(["listStreams", "getStream", "updateStream"])
const THREAD_ANCHOR_CHANGE_OPERATIONS = new Set<OperationId>([...STREAM_ANCHOR_OPERATIONS, "completeDelegation"])
const STREAM_OBJECT_OPERATIONS = new Set<OperationId>([...STREAM_ANCHOR_OPERATIONS, "archiveStream", "unarchiveStream"])

function downgradeStreamAnchor(stream: Record<string, unknown>): Record<string, unknown> {
  const { anchorId, ...rest } = stream
  if (typeof anchorId === "string" && isMessageId(anchorId)) {
    return { ...rest, parentMessageId: anchorId }
  }
  return rest
}

function lowerData(payload: unknown, lower: (item: Record<string, unknown>) => Record<string, unknown>): unknown {
  if (payload === null || typeof payload !== "object") return payload
  const envelope = payload as Record<string, unknown>
  const { data } = envelope
  if (Array.isArray(data)) return { ...envelope, data: data.map((item) => lower(item as Record<string, unknown>)) }
  if (data && typeof data === "object") return { ...envelope, data: lower(data as Record<string, unknown>) }
  return payload
}

function restoreParentMessageIdInSpec(node: unknown): unknown {
  if (Array.isArray(node)) return node.map(restoreParentMessageIdInSpec)
  if (node && typeof node === "object") {
    const obj = node as Record<string, unknown>
    const props = obj.properties as Record<string, unknown> | undefined
    if (props && "anchorId" in props && "id" in props) {
      const { anchorId: _anchorId, ...restProps } = props
      return {
        ...obj,
        properties: {
          ...Object.fromEntries(Object.entries(restProps).map(([k, v]) => [k, restoreParentMessageIdInSpec(v)])),
          parentMessageId: { type: "string" },
        },
      }
    }
    const restored = Object.fromEntries(Object.entries(obj).map(([k, v]) => [k, restoreParentMessageIdInSpec(v)]))
    if (obj.operationId === "completeDelegation") {
      return {
        ...restored,
        description:
          "Complete the claimed delegation. When resultMarkdown is given, a compact resultMessageId anchor is posted to the delegation stream and the full result is posted in resultThreadId. Both writes share the completion transaction. Authenticated with the per-claim token in the X-Threa-Callback-Token header.",
      }
    }
    return restored
  }
  return node
}

const SLOT_MAP_OPERATIONS = new Set<OperationId>([
  "listMessages",
  "sendMessage",
  "listConversationMessages",
  "findMessagesByMetadata",
  "updateMessage",
  "completeBotInvocation",
  "searchMessages",
])

function removeFieldsFromNode(node: unknown, fields: readonly string[]): unknown {
  if (Array.isArray(node)) return node.map((item) => removeFieldsFromNode(item, fields))
  if (node && typeof node === "object") {
    const obj = node as Record<string, unknown>
    const cleaned = Object.fromEntries(
      Object.entries(obj)
        .filter(([key]) => !fields.includes(key))
        .map(([key, value]) => [key, removeFieldsFromNode(value, fields)])
    )
    if (Array.isArray(obj.required)) {
      cleaned.required = obj.required.filter((entry: unknown) => !fields.includes(entry as string))
    }
    return cleaned
  }
  return node
}

function stripSlotsFromSpec(node: unknown): unknown {
  if (Array.isArray(node)) return node.map(stripSlotsFromSpec)
  if (node && typeof node === "object") {
    const obj = node as Record<string, unknown>
    if (typeof obj.operationId === "string" && SLOT_MAP_OPERATIONS.has(obj.operationId as OperationId)) {
      return { ...obj, responses: removeFieldsFromNode(obj.responses, ["slots"]) }
    }
    return Object.fromEntries(Object.entries(obj).map(([key, value]) => [key, stripSlotsFromSpec(value)]))
  }
  return node
}

const LEGACY_SLOT_KEY_PREFIX = "shared:"
const LEGACY_SLOTS_DESCRIPTION =
  "Hydration for cross-stream shared-message pointers in the returned messages, keyed by `shared:<messageId>`. Always present; empty when no message references a shared source."
const PINNED_SLOT_FIELDS = ["version", "currentRevision", "range"]
const LEGACY_SLOT_CONTENT_DESCRIPTION =
  "Source message content as markdown. The canonical rich-text JSON stays internal."

type LegacySlot = Record<string, unknown> & { messageId?: unknown; state?: unknown; version?: unknown; range?: unknown }

function legacySlotPreference(slot: LegacySlot): number {
  if (slot.state !== "ok") return -1
  const version = typeof slot.version === "number" ? slot.version : 0
  return (slot.range == null ? 1_000_000 : 0) + version
}

function downgradeSlotsToLegacyKeys(slots: Record<string, unknown>): Record<string, unknown> {
  const legacy: Record<string, LegacySlot> = {}
  for (const value of Object.values(slots)) {
    if (!value || typeof value !== "object") continue
    const slot = value as LegacySlot
    if (typeof slot.messageId !== "string") continue
    if (slot.state === "ok" && slot.range != null) continue
    const key = `${LEGACY_SLOT_KEY_PREFIX}${slot.messageId}`
    const existing = legacy[key]
    if (!existing || legacySlotPreference(slot) > legacySlotPreference(existing)) legacy[key] = slot
  }
  return Object.fromEntries(
    Object.entries(legacy).map(([key, slot]) => [
      key,
      Object.fromEntries(Object.entries(slot).filter(([field]) => !PINNED_SLOT_FIELDS.includes(field))),
    ])
  )
}

function stripPinFieldsFromSpec(node: unknown): unknown {
  if (Array.isArray(node)) return node.map(stripPinFieldsFromSpec)
  if (node && typeof node === "object") {
    const obj = node as Record<string, unknown>
    const out: Record<string, unknown> = {}
    for (const [key, value] of Object.entries(obj)) out[key] = stripPinFieldsFromSpec(value)
    const props = out.properties as Record<string, unknown> | undefined
    if (props && "currentRevision" in props && "content" in props) {
      out.properties = Object.fromEntries(
        Object.entries(props)
          .filter(([field]) => !PINNED_SLOT_FIELDS.includes(field))
          .map(([field, value]) => {
            if (!value || typeof value !== "object") return [field, value]
            if (field === "content") {
              return [field, { ...(value as Record<string, unknown>), description: LEGACY_SLOT_CONTENT_DESCRIPTION }]
            }
            if (field === "attachments") {
              const { description: _pinned, ...rest } = value as Record<string, unknown>
              return [field, rest]
            }
            return [field, value]
          })
      )
      if (Array.isArray(out.required)) {
        out.required = out.required.filter((entry: unknown) => !PINNED_SLOT_FIELDS.includes(entry as string))
      }
    }
    if (typeof out.description === "string" && out.description.startsWith("Hydration for shared-message pointers")) {
      out.description = LEGACY_SLOTS_DESCRIPTION
    }
    return out
  }
  return node
}

const UNCLAIMED_USER_OPERATIONS = new Set<OperationId>(["listUsers"])

function requireEmailInNode(node: unknown): unknown {
  if (Array.isArray(node)) return node.map(requireEmailInNode)
  if (node && typeof node === "object") {
    const obj = node as Record<string, unknown>
    const out = Object.fromEntries(Object.entries(obj).map(([key, value]) => [key, requireEmailInNode(value)]))
    const props = obj.properties as Record<string, unknown> | undefined
    if (props && "email" in props && Array.isArray(obj.required)) {
      const required = new Set([...obj.required, "email"])
      out.required = Object.keys(props).filter((key) => required.has(key))
    }
    return out
  }
  return node
}

function requireUserEmailInSpec(node: unknown): unknown {
  if (Array.isArray(node)) return node.map(requireUserEmailInSpec)
  if (node && typeof node === "object") {
    const obj = node as Record<string, unknown>
    if (typeof obj.operationId === "string" && UNCLAIMED_USER_OPERATIONS.has(obj.operationId as OperationId)) {
      return { ...obj, responses: requireEmailInNode(obj.responses) }
    }
    return Object.fromEntries(Object.entries(obj).map(([key, value]) => [key, requireUserEmailInSpec(value)]))
  }
  return node
}

function downgradeSourceVisibility(slot: unknown): unknown {
  if (!slot || typeof slot !== "object") return slot
  const { sourceVisibility } = slot as Record<string, unknown>
  return sourceVisibility === Visibilities.GUEST_PUBLIC ? { ...slot, sourceVisibility: Visibilities.PUBLIC } : slot
}

function downgradeStreamVisibility(stream: Record<string, unknown>): Record<string, unknown> {
  return stream.visibility === Visibilities.GUEST_PUBLIC ? { ...stream, visibility: Visibilities.PUBLIC } : stream
}

function dropGuestPublicFromSpec(node: unknown): unknown {
  if (Array.isArray(node)) return node.map(dropGuestPublicFromSpec)
  if (node && typeof node === "object") {
    const out = Object.fromEntries(Object.entries(node).map(([key, value]) => [key, dropGuestPublicFromSpec(value)]))
    const props = out.properties as Record<string, unknown> | undefined
    const visibility = props?.sourceVisibility as Record<string, unknown> | undefined
    if (visibility && Array.isArray(visibility.enum)) {
      out.properties = {
        ...props,
        sourceVisibility: { ...visibility, enum: visibility.enum.filter((v) => v !== Visibilities.GUEST_PUBLIC) },
      }
    }
    return out
  }
  return node
}

const DOC_OBJECT_OPERATIONS = new Set<OperationId>(["listDocs", "getDoc", "createDoc", "moveDoc"])

function requireDocHostInSpec(node: unknown): unknown {
  if (Array.isArray(node)) return node.map(requireDocHostInSpec)
  if (node && typeof node === "object") {
    const obj = node as Record<string, unknown>
    const out = Object.fromEntries(Object.entries(obj).map(([key, value]) => [key, requireDocHostInSpec(value)]))
    const props = obj.properties as Record<string, unknown> | undefined
    if (props && "hostStreamId" in props) {
      out.properties = { ...(out.properties as Record<string, unknown>), hostStreamId: { type: "string" } }
    }
    return out
  }
  return node
}

const INSUFFICIENT_SCOPE_VERSION: ApiVersion = "2026-12-14"

const MEMO_OPERATIONS = new Set<OperationId>(["searchMemos", "recallMemos", "getMemo"])

const ACTION_ITEM_FIELDS = ["ownerUserId", "dueAt"]

function downgradeMemo({
  ownerUserId: _owner,
  dueAt: _due,
  ...memo
}: Record<string, unknown>): Record<string, unknown> {
  return memo.knowledgeType === KnowledgeTypes.ACTION_ITEM ? { ...memo, knowledgeType: KnowledgeTypes.CONTEXT } : memo
}

function downgradeMemoResult(result: Record<string, unknown>): Record<string, unknown> {
  if (result.memo && typeof result.memo === "object") {
    return { ...result, memo: downgradeMemo(result.memo as Record<string, unknown>) }
  }
  return downgradeMemo(result)
}

function dropActionItemFromEnums(node: unknown): unknown {
  if (Array.isArray(node)) return node.map(dropActionItemFromEnums)
  if (node && typeof node === "object") {
    const out = Object.fromEntries(Object.entries(node).map(([key, value]) => [key, dropActionItemFromEnums(value)]))
    if (Array.isArray(out.enum)) out.enum = out.enum.filter((value) => value !== KnowledgeTypes.ACTION_ITEM)
    return out
  }
  return node
}

function dropActionItemFromSpec(node: unknown): unknown {
  if (Array.isArray(node)) return node.map(dropActionItemFromSpec)
  if (node && typeof node === "object") {
    const obj = node as Record<string, unknown>
    if (typeof obj.operationId === "string" && MEMO_OPERATIONS.has(obj.operationId as OperationId)) {
      return removeFieldsFromNode(dropActionItemFromEnums(obj), ACTION_ITEM_FIELDS)
    }
    return Object.fromEntries(Object.entries(obj).map(([key, value]) => [key, dropActionItemFromSpec(value)]))
  }
  return node
}

export const VERSION_CHANGES: VersionChange[] = [
  {
    version: "2026-07-22",
    description:
      "Threads can now anchor on cards: stream `parentMessageId` became `anchorId`, and current-version delegation completions put results directly in the card thread while 2026-07-12 retains its synthetic message anchor.",
    operations: THREAD_ANCHOR_CHANGE_OPERATIONS,
    downgradeResponse: (payload, context) => {
      if (context.operationId === "completeDelegation") return payload
      return lowerData(payload, downgradeStreamAnchor)
    },
    downgradeSpec: (spec) => restoreParentMessageIdInSpec(spec) as OpenApiSpec,
  },
  {
    version: "2026-07-24",
    description:
      "Message responses now include a top-level `slots` map hydrating cross-stream shared-message pointers (keyed `shared:<messageId>`, markdown content only). Pins before this version have the map stripped.",
    operations: SLOT_MAP_OPERATIONS,
    downgradeResponse: (payload, context) => {
      if (!SLOT_MAP_OPERATIONS.has(context.operationId)) return payload
      if (payload === null || typeof payload !== "object") return payload
      const { slots: _slots, ...rest } = payload as Record<string, unknown>
      return rest
    },
    downgradeSpec: (spec) => stripSlotsFromSpec(spec) as OpenApiSpec,
  },
  {
    version: "2026-08-21",
    description:
      "Shared-message and quote references pin a source revision and optional span. `slots` keys carry the reference (`shared:<messageId>[@<version>[:<from>-<to>]]`), `ok` slots gain `version`, `currentRevision` and `range`, and `content` is the revision the reference names rather than the source as it now reads. Pins before this version still get one `shared:<messageId>` key per source, the whole-message slot at the highest version, without the pin fields; a reference to a span of a message is omitted for those pins, since that shape cannot say it is a fragment.",
    operations: SLOT_MAP_OPERATIONS,
    downgradeResponse: (payload, context) => {
      if (!SLOT_MAP_OPERATIONS.has(context.operationId)) return payload
      if (payload === null || typeof payload !== "object") return payload
      const envelope = payload as Record<string, unknown>
      if (!envelope.slots || typeof envelope.slots !== "object") return payload
      return { ...envelope, slots: downgradeSlotsToLegacyKeys(envelope.slots as Record<string, unknown>) }
    },
    downgradeSpec: (spec) => stripPinFieldsFromSpec(spec) as OpenApiSpec,
  },
  {
    version: "2026-10-01",
    description:
      "A workspace can list people who have not claimed an account yet. Such a user may have no `email`, so `email` is optional on users. Pins before this version never see a user without an email.",
    operations: UNCLAIMED_USER_OPERATIONS,
    downgradeResponse: (payload, context) => {
      if (!UNCLAIMED_USER_OPERATIONS.has(context.operationId)) return payload
      if (payload === null || typeof payload !== "object") return payload
      const envelope = payload as Record<string, unknown>
      if (!Array.isArray(envelope.data)) return payload
      return {
        ...envelope,
        data: envelope.data.filter((user) => typeof (user as Record<string, unknown>).email === "string"),
      }
    },
    downgradeSpec: (spec) => requireUserEmailInSpec(spec) as OpenApiSpec,
  },
  {
    version: "2026-10-04",
    description:
      "Streams gain the `guest_public` visibility: readable by guests, who cannot browse `public` channels. A stream's `visibility`, and a `private` shared-message slot's `sourceVisibility`, can now be `guest_public`. Pins before this version see `public` there instead.",
    operations: new Set<OperationId>([...SLOT_MAP_OPERATIONS, ...STREAM_OBJECT_OPERATIONS]),
    downgradeResponse: (payload, context) => {
      if (STREAM_OBJECT_OPERATIONS.has(context.operationId)) return lowerData(payload, downgradeStreamVisibility)
      if (!SLOT_MAP_OPERATIONS.has(context.operationId)) return payload
      if (payload === null || typeof payload !== "object") return payload
      const envelope = payload as Record<string, unknown>
      if (!envelope.slots || typeof envelope.slots !== "object") return payload
      return {
        ...envelope,
        slots: Object.fromEntries(
          Object.entries(envelope.slots).map(([key, slot]) => [key, downgradeSourceVisibility(slot)])
        ),
      }
    },
    downgradeSpec: (spec) => dropGuestPublicFromSpec(spec) as OpenApiSpec,
  },
  {
    version: "2026-10-29",
    description:
      "Docs can be top-level, with no host stream: such a doc's `hostStreamId` is null. `createDoc` without `streamId` creates one, with an optional `visibility`, and `moveDoc` with a null `toStreamId` lifts a doc to the top level. Pins before this version never see a top-level doc in `listDocs`.",
    operations: DOC_OBJECT_OPERATIONS,
    downgradeResponse: (payload, context) => {
      if (context.operationId !== "listDocs") return payload
      if (payload === null || typeof payload !== "object") return payload
      const envelope = payload as Record<string, unknown>
      if (!Array.isArray(envelope.data)) return payload
      return {
        ...envelope,
        data: envelope.data.filter((doc) => typeof (doc as Record<string, unknown>).hostStreamId === "string"),
      }
    },
    downgradeSpec: (spec) => requireDocHostInSpec(spec) as OpenApiSpec,
  },
  {
    version: "2026-12-06",
    description:
      "Memos gain the `action_item` knowledge type: work a named person still owes. A memo's `knowledgeType` can now be `action_item`, and memos carry `ownerUserId`, the user who owes the work, and `dueAt`, both null unless an action item names them. `searchMemos` accepts `action_item` as a `knowledgeType` filter and an `ownerUserId` filter. Pins before this version see `context` instead of `action_item`, get neither field, and have an `ownerUserId` filter ignored like any field the request does not know.",
    operations: MEMO_OPERATIONS,
    upgradeRequest: (body, context) => {
      if (context.operationId !== "searchMemos" || body === null || typeof body !== "object") return body
      const { ownerUserId: _owner, ...rest } = body as Record<string, unknown>
      const { knowledgeType } = rest
      if (!Array.isArray(knowledgeType) || !knowledgeType.includes(KnowledgeTypes.CONTEXT)) return rest
      return { ...rest, knowledgeType: [...knowledgeType, KnowledgeTypes.ACTION_ITEM] }
    },
    downgradeResponse: (payload, context) => {
      if (!MEMO_OPERATIONS.has(context.operationId)) return payload
      return lowerData(payload, downgradeMemoResult)
    },
    downgradeSpec: (spec) => dropActionItemFromSpec(spec) as OpenApiSpec,
  },
  {
    version: INSUFFICIENT_SCOPE_VERSION,
    description:
      'A key missing a scope an operation needs gets `403` with code `INSUFFICIENT_SCOPE`, `details.requiredScopes` listing the scopes the operation needs, and a `WWW-Authenticate: Bearer error="insufficient_scope", scope="..."` header, so a caller can tell a wrong id from a key that cannot do this and ask for the right scope. Pins before this version keep getting `404 NOT_FOUND` for a missing scope.',
    operations: new Set<OperationId>(),
  },
]

export function explainsInsufficientScope(version: ApiVersion): boolean {
  return version >= INSUFFICIENT_SCOPE_VERSION
}

export function assertChangesAscending(changes: readonly VersionChange[]): void {
  for (let i = 1; i < changes.length; i++) {
    if (changes[i - 1].version >= changes[i].version) {
      throw new Error("VERSION_CHANGES must be strictly ascending by version")
    }
  }
}

assertChangesAscending(VERSION_CHANGES)

const KNOWN = new Set<string>(API_VERSIONS)

export function parseApiVersion(raw: string): ApiVersion {
  if (!KNOWN.has(raw)) {
    throw new HttpError(`Unknown API version "${raw}". Known versions: ${API_VERSIONS.join(", ")}`, {
      status: 400,
      code: "INVALID_API_VERSION",
    })
  }
  return raw as ApiVersion
}

export function changesAfter(clientVersion: ApiVersion, changes: readonly VersionChange[] = VERSION_CHANGES) {
  return changes.filter((c) => c.version > clientVersion)
}

export function deriveVersionSpec(
  canonical: OpenApiSpec,
  version: ApiVersion,
  changes: readonly VersionChange[] = VERSION_CHANGES
): OpenApiSpec {
  const pending = changesAfter(version, changes)
  let spec = structuredClone(canonical)
  for (let i = pending.length - 1; i >= 0; i--) {
    const change = pending[i]
    if (change.downgradeSpec) spec = change.downgradeSpec(spec)
  }
  spec.info = { ...(spec.info as Record<string, unknown>), version }
  return spec
}

export { API_VERSIONS, CURRENT_API_VERSION }
export type { ApiVersion, OpenApiSpec, VersionChange } from "./types"
