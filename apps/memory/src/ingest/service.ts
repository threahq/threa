import type { Pool, PoolClient } from "pg"
import {
  eventId,
  logger,
  messageId as mintMessageId,
  streamId as mintStreamId,
  userId as mintUserId,
  withTransaction,
} from "@threahq/backend-common"
import {
  isMemoryAutomationOn,
  RecordMessageRepository,
  RecordOutboxRepository,
  RecordStreamRepository,
  UserExternalIdentityRepository,
  type RecordOutboxEntry,
  type UserExternalIdentity,
} from "@threahq/record"
import {
  AuthorTypes,
  StreamTypes,
  type IngestBatchResponse,
  type IngestOp,
  type IngestOpResult,
  type IngestRejectionCode,
  type Visibility,
} from "@threahq/types"
import type { IntegrationPrincipal } from "../auth/key-service"
import { PersonalKeyRepository } from "../auth/keys-repository"
import { parseMessageContent, resolveMessageContent, type ParsedMessageContent } from "./content"
import {
  IngestRepository,
  type IngestAuthorWrite,
  type IngestMessageInsert,
  type IngestMessageUpdate,
  type IngestRef,
  type IngestRefKind,
  type IngestRefWrite,
  type IngestStreamInsert,
} from "./repository"

type OpOf<K extends IngestOp["op"]> = Extract<IngestOp, { op: K }>

interface Indexed<T> {
  index: number
  op: T
}

interface MessageCandidate extends Indexed<OpOf<"message.upsert">> {
  containerId: string
  authorId: string
  recordId: string
}

interface ContainerStream {
  visibility: Visibility
  rootStreamId: string | null
}

const refKey = (kind: IngestRefKind, externalId: string) => `${kind}\u0000${externalId}`
const authorKey = (externalTeamId: string, externalId: string) => `${externalTeamId}\u0000${externalId}`

function opsOf<K extends IngestOp["op"]>(ops: IngestOp[], kind: K): Indexed<OpOf<K>>[] {
  return ops.flatMap((op, index) => (op.op === kind ? [{ index, op: op as OpOf<K> }] : []))
}

export class IngestService {
  private pool: Pool

  constructor(deps: { pool: Pool }) {
    this.pool = deps.pool
  }

  /**
   * Applies a batch in one transaction under the source's lock: ops run by phase (authors, containers, hidden flags,
   * members, messages, deletes, purges, key revocations), never in array order. An op that cannot apply is `rejected` without failing
   * the rest; a database error fails the whole batch with nothing applied.
   */
  async applyBatch(principal: IntegrationPrincipal, ops: IngestOp[]): Promise<IngestBatchResponse> {
    const contents = new Map<number, ParsedMessageContent>()
    ops.forEach((op, index) => {
      if (op.op !== "message.upsert") return
      const content = parseMessageContent(op.markdown)
      contents.set(index, content)
      if (!content.formatted) {
        logger.warn(
          { workspaceId: principal.workspaceId, source: principal.source, externalId: op.externalId },
          "Ingested message stored as plain text: too many unclosed brackets to parse"
        )
      }
    })
    return withTransaction(this.pool, async (tx) => {
      await IngestRepository.lockSource(tx, principal.workspaceId, principal.source)
      const batch = new IngestBatch(tx, principal, ops, contents)
      return { results: await batch.apply() }
    })
  }

  async listOffContainers(principal: IntegrationPrincipal): Promise<string[]> {
    return IngestRepository.listOffContainerIds(this.pool, principal.workspaceId, principal.source)
  }
}

class IngestBatch {
  private readonly workspaceId: string
  private readonly source: string
  private readonly results = new Map<number, IngestOpResult>()
  private readonly refs = new Map<string, IngestRef>()
  private readonly mintedMessageIds = new Map<string, string>()
  private readonly usersByExternalId = new Map<string, Set<string>>()
  private readonly usersByAuthorKey = new Map<string, string>()
  private readonly authorVersions = new Map<string, number>()
  private readonly messageRows = new Map<string, { streamId: string; deleted: boolean }>()
  private readonly containerStreams = new Map<string, ContainerStream>()
  private readonly threadContainers = new Map<string, string | null>()
  private readonly touchedStreamIds = new Set<string>()
  private readonly outbox: RecordOutboxEntry[] = []
  private readonly deletedMessageIds: string[] = []

  constructor(
    private readonly tx: PoolClient,
    private readonly principal: IntegrationPrincipal,
    private readonly ops: IngestOp[],
    private readonly contents: Map<number, ParsedMessageContent>
  ) {
    this.workspaceId = principal.workspaceId
    this.source = principal.source
  }

  async apply(): Promise<IngestOpResult[]> {
    await this.load()
    await this.applyAuthors(opsOf(this.ops, "author.upsert"))
    await this.applyContainers(opsOf(this.ops, "container.upsert"))
    await this.applyHidden(opsOf(this.ops, "container.hidden.set"))
    await this.applyMembers(opsOf(this.ops, "container.members.set"))
    await this.applyMessages(opsOf(this.ops, "message.upsert"))
    await this.applyDeletes(opsOf(this.ops, "message.delete"))
    await this.applyPurges(opsOf(this.ops, "container.purge"))
    await IngestRepository.refreshReplyCounts(this.tx, this.workspaceId, [...this.touchedStreamIds])
    await this.applyRevocations(opsOf(this.ops, "user.revoke_keys"), opsOf(this.ops, "source.revoke_keys"))
    await RecordOutboxRepository.insertMany(this.tx, this.outbox)
    // After the insert, so the create event of a message created and deleted in this batch is emptied too.
    await IngestRepository.scrubDeletedMessageEvents(this.tx, this.workspaceId, this.deletedMessageIds)
    return [...this.results.values()].sort((a, b) => a.index - b.index)
  }

  private async load(): Promise<void> {
    const containerIds = new Set<string>()
    const messageIds = new Set<string>()
    const threadIds = new Set<string>()
    const externalUserIds = new Set<string>()
    for (const op of this.ops) {
      switch (op.op) {
        case "author.upsert":
          externalUserIds.add(op.externalId)
          break
        case "container.upsert":
        case "container.hidden.set":
        case "container.purge":
          containerIds.add(op.externalId)
          break
        case "container.members.set":
          containerIds.add(op.externalId)
          for (const member of op.memberExternalIds) externalUserIds.add(member)
          break
        case "message.upsert":
          containerIds.add(op.containerExternalId)
          messageIds.add(op.externalId)
          externalUserIds.add(op.authorExternalId)
          if (op.threadParentExternalId) {
            messageIds.add(op.threadParentExternalId)
            threadIds.add(op.threadParentExternalId)
          }
          break
        case "message.delete":
          messageIds.add(op.externalId)
          break
        case "user.revoke_keys":
          externalUserIds.add(op.externalId)
          break
      }
    }
    for (const content of this.contents.values()) {
      for (const pointer of content.pointers) {
        if (pointer.kind === "user") externalUserIds.add(pointer.externalId)
        else containerIds.add(pointer.externalId)
      }
    }

    const keys = [
      ...[...containerIds].map((externalId) => ({ kind: "container" as const, externalId })),
      ...[...messageIds].map((externalId) => ({ kind: "message" as const, externalId })),
      ...[...threadIds].map((externalId) => ({ kind: "thread" as const, externalId })),
    ]
    for (const ref of await IngestRepository.findRefs(this.tx, this.workspaceId, this.source, keys)) {
      this.refs.set(refKey(ref.kind, ref.externalId), ref)
    }

    const links = await UserExternalIdentityRepository.findByExternalUserIds(this.tx, this.workspaceId, this.source, [
      ...externalUserIds,
    ])
    for (const link of links) this.linkUser(link.externalTeamId, link.externalUserId, link.userId)
    const versions = await IngestRepository.findAuthorVersions(this.tx, this.workspaceId, [
      ...new Set(links.map((link) => link.userId)),
    ])
    for (const [userId, version] of versions) this.authorVersions.set(userId, version)

    const refsOf = (kind: IngestRefKind) =>
      [...this.refs.values()].filter((ref) => ref.kind === kind).map((ref) => ref.recordId)
    const messages = await RecordMessageRepository.findByIds(this.tx, this.workspaceId, refsOf("message"))
    for (const message of messages.values()) {
      this.messageRows.set(message.id, { streamId: message.streamId, deleted: message.deletedAt !== null })
    }
    const streamIds = [...refsOf("container"), ...refsOf("thread")]
    for (const stream of await RecordStreamRepository.findByIds(this.tx, this.workspaceId, streamIds)) {
      if (stream.type === StreamTypes.THREAD) this.threadContainers.set(stream.id, stream.parentStreamId)
      else this.containerStreams.set(stream.id, { visibility: stream.visibility, rootStreamId: stream.rootStreamId })
    }
  }

  private linkUser(externalTeamId: string, externalUserId: string, userId: string): void {
    this.usersByAuthorKey.set(authorKey(externalTeamId, externalUserId), userId)
    const userIds = this.usersByExternalId.get(externalUserId) ?? new Set<string>()
    userIds.add(userId)
    this.usersByExternalId.set(externalUserId, userIds)
  }

  /** Ops name users without their team; an id linked in more than one team resolves to nobody. */
  private resolveUser(externalUserId: string): string | null {
    const userIds = this.usersByExternalId.get(externalUserId)
    return userIds?.size === 1 ? [...userIds][0]! : null
  }

  private messageRecordId(externalId: string): string {
    const existing = this.refs.get(refKey("message", externalId))?.recordId ?? this.mintedMessageIds.get(externalId)
    if (existing) return existing
    const minted = mintMessageId()
    this.mintedMessageIds.set(externalId, minted)
    return minted
  }

  private applied(index: number, recordId: string | null): void {
    this.results.set(index, { index, status: "applied", recordId })
  }

  private stale(index: number): void {
    this.results.set(index, { index, status: "stale" })
  }

  private rejected(index: number, code: IngestRejectionCode): void {
    this.results.set(index, { index, status: "rejected", code })
  }

  /** The highest version per key goes on to be decided; every other op for that key is stale. */
  private latest<T extends { version: number }>(entries: Indexed<T>[], keyOf: (op: T) => string): Indexed<T>[] {
    const winners = new Map<string, Indexed<T>>()
    for (const entry of entries) {
      const key = keyOf(entry.op)
      const current = winners.get(key)
      if (!current || entry.op.version > current.op.version) {
        if (current) this.stale(current.index)
        winners.set(key, entry)
      } else {
        this.stale(entry.index)
      }
    }
    return [...winners.values()]
  }

  private setRef(write: IngestRefWrite, membersVersion: number): void {
    const key = refKey(write.kind, write.externalId)
    const prior = this.refs.get(key)
    this.refs.set(key, {
      kind: write.kind,
      externalId: write.externalId,
      recordId: write.recordId,
      state: write.state,
      externalVersion: write.version,
      membersVersion,
      external: write.container?.external ?? false,
      hidden: prior?.hidden ?? false,
      hiddenVersion: prior?.hiddenVersion ?? 0,
    })
  }

  private async writeRefs(writes: IngestRefWrite[]): Promise<void> {
    await IngestRepository.upsertRefs(this.tx, this.workspaceId, this.source, writes)
  }

  private async applyAuthors(entries: Indexed<OpOf<"author.upsert">>[]): Promise<void> {
    const writes: IngestAuthorWrite[] = []
    const links: UserExternalIdentity[] = []
    for (const { index, op } of this.latest(entries, (op) => authorKey(op.externalTeamId, op.externalId))) {
      const existing = this.usersByAuthorKey.get(authorKey(op.externalTeamId, op.externalId))
      if (existing && (this.authorVersions.get(existing) ?? -1) >= op.version) {
        this.stale(index)
        continue
      }
      const userId = existing ?? mintUserId()
      if (!existing) {
        links.push({ provider: this.source, externalTeamId: op.externalTeamId, externalUserId: op.externalId, userId })
        this.linkUser(op.externalTeamId, op.externalId, userId)
      }
      this.authorVersions.set(userId, op.version)
      writes.push({
        userId,
        name: op.name,
        timezone: op.timezone,
        locale: op.locale,
        version: op.version,
        guest: op.guest,
        external: op.external,
        deactivated: op.deactivated,
      })
      this.applied(index, userId)
    }
    if (writes.length === 0) return

    await IngestRepository.upsertAuthors(this.tx, this.workspaceId, this.source, writes)
    await UserExternalIdentityRepository.insertManyIfAbsent(this.tx, this.workspaceId, links)
    await PersonalKeyRepository.revokeForIneligibleUsers(
      this.tx,
      this.workspaceId,
      writes.map((write) => write.userId)
    )
  }

  private async applyContainers(entries: Indexed<OpOf<"container.upsert">>[]): Promise<void> {
    const inserts: IngestStreamInsert[] = []
    const updates: Array<{ id: string; displayName: string | null; visibility: Visibility }> = []
    const refWrites: IngestRefWrite[] = []
    const switchOff: string[] = []
    for (const { index, op } of this.latest(entries, (op) => op.externalId)) {
      const ref = this.refs.get(refKey("container", op.externalId))
      if (ref && ref.externalVersion >= op.version) {
        this.stale(index)
        continue
      }
      const streamId = ref?.recordId ?? mintStreamId()
      if (op.external && !ref?.external) switchOff.push(streamId)
      if (ref) {
        updates.push({ id: streamId, displayName: op.name, visibility: op.visibility })
      } else {
        inserts.push({
          id: streamId,
          type: op.kind === "channel" ? StreamTypes.CHANNEL : StreamTypes.DM,
          visibility: op.visibility,
          displayName: op.name,
          rootStreamId: null,
          parentStreamId: null,
          parentAnchorId: null,
          createdBy: this.principal.keyId,
        })
      }
      const write: IngestRefWrite = {
        kind: "container",
        externalId: op.externalId,
        recordId: streamId,
        state: "live",
        version: op.version,
        permalink: null,
        container: { kind: op.kind, external: op.external },
      }
      refWrites.push(write)
      this.setRef(write, ref?.membersVersion ?? 0)
      this.containerStreams.set(streamId, { visibility: op.visibility, rootStreamId: null })
      this.applied(index, streamId)
    }
    await IngestRepository.insertStreams(this.tx, this.workspaceId, inserts)
    await IngestRepository.updateContainers(this.tx, this.workspaceId, updates)
    await IngestRepository.switchMemoryOff(this.tx, this.workspaceId, switchOff)
    await this.writeRefs(refWrites)
  }

  /** An unknown container has nothing to hide; the source repeats the flag once the container exists. */
  private async applyHidden(entries: Indexed<OpOf<"container.hidden.set">>[]): Promise<void> {
    const writes: Array<{ externalId: string; hidden: boolean; version: number }> = []
    for (const { index, op } of this.latest(entries, (op) => op.externalId)) {
      const ref = this.refs.get(refKey("container", op.externalId))
      if (!ref) {
        this.applied(index, null)
        continue
      }
      if (ref.hiddenVersion >= op.version) {
        this.stale(index)
        continue
      }
      writes.push({ externalId: op.externalId, hidden: op.hidden, version: op.version })
      ref.hidden = op.hidden
      ref.hiddenVersion = op.version
      this.applied(index, ref.recordId)
    }
    await IngestRepository.setHidden(this.tx, this.workspaceId, this.source, writes)
  }

  /** A purge is terminal and repeatable: a container already gone, or never seen, is applied with nothing removed. */
  private async applyPurges(entries: Indexed<OpOf<"container.purge">>[]): Promise<void> {
    const containerIds = new Set<string>()
    for (const { index, op } of entries) {
      const key = refKey("container", op.externalId)
      const ref = this.refs.get(key)
      if (ref) containerIds.add(ref.recordId)
      this.refs.delete(key)
      this.applied(index, null)
    }
    const purged = new Set(
      await IngestRepository.purgeContainers(this.tx, this.workspaceId, this.source, [...containerIds])
    )
    if (purged.size === 0) return
    const kept = this.outbox.filter((entry) => !purged.has(entry.payload.streamId))
    this.outbox.splice(0, this.outbox.length, ...kept)
    for (const streamId of purged) this.touchedStreamIds.delete(streamId)
  }

  /** The containers memory reads. A container is never a thread, so its own mode governs it and its threads. */
  private async containersOn(containerIds: string[]): Promise<Set<string>> {
    const modes = await IngestRepository.lockMemoryModes(this.tx, this.workspaceId, [...new Set(containerIds)])
    return new Set([...modes].filter(([, memoryMode]) => isMemoryAutomationOn({ memoryMode })).map(([id]) => id))
  }

  private async applyMembers(entries: Indexed<OpOf<"container.members.set">>[]): Promise<void> {
    const snapshots: Array<{ streamId: string; memberIds: string[] }> = []
    const versions: Array<{ externalId: string; version: number }> = []
    for (const { index, op } of this.latest(entries, (op) => op.externalId)) {
      const ref = this.refs.get(refKey("container", op.externalId))
      if (!ref) {
        this.rejected(index, "unknown_container")
        continue
      }
      if (ref.membersVersion >= op.version) {
        this.stale(index)
        continue
      }
      const memberIds = op.memberExternalIds.map((externalId) => this.resolveUser(externalId))
      if (memberIds.some((memberId) => memberId === null)) {
        this.rejected(index, "unknown_member")
        continue
      }
      snapshots.push({ streamId: ref.recordId, memberIds: [...new Set(memberIds as string[])] })
      versions.push({ externalId: op.externalId, version: op.version })
      ref.membersVersion = op.version
      this.applied(index, ref.recordId)
    }
    await IngestRepository.replaceMembers(this.tx, this.workspaceId, snapshots)
    await IngestRepository.setMembersVersions(this.tx, this.workspaceId, this.source, versions)
  }

  private async applyMessages(entries: Indexed<OpOf<"message.upsert">>[]): Promise<void> {
    const candidates: MessageCandidate[] = []
    const latest = this.latest(entries, (op) => op.externalId)
    const containerOn = await this.containersOn(
      latest.flatMap(({ op }) => {
        const container = this.refs.get(refKey("container", op.containerExternalId))
        return container ? [container.recordId] : []
      })
    )
    for (const { index, op } of latest) {
      const container = this.refs.get(refKey("container", op.containerExternalId))
      if (!container) {
        this.rejected(index, "unknown_container")
        continue
      }
      if (container.hidden || !containerOn.has(container.recordId)) {
        this.rejected(index, "container_off")
        continue
      }
      const authorId = this.resolveUser(op.authorExternalId)
      if (!authorId) {
        this.rejected(index, "unknown_author")
        continue
      }
      const ref = this.refs.get(refKey("message", op.externalId))
      if (ref && (ref.state === "deleted" || ref.externalVersion >= op.version)) {
        this.stale(index)
        continue
      }
      const row = ref ? this.messageRows.get(ref.recordId) : undefined
      const thread = op.threadParentExternalId ? this.refs.get(refKey("thread", op.threadParentExternalId)) : undefined
      const namedStreamId = op.threadParentExternalId ? thread?.recordId : container.recordId
      const threadElsewhere = thread !== undefined && this.threadContainers.get(thread.recordId) !== container.recordId
      if (threadElsewhere || (row && row.streamId !== namedStreamId)) {
        this.rejected(index, "placement_changed")
        continue
      }
      candidates.push({
        index,
        op,
        containerId: container.recordId,
        authorId,
        recordId: this.messageRecordId(op.externalId),
      })
    }

    const survivors = await this.withoutOrderKeyConflicts(candidates)
    const appliedExternalIds = new Set(survivors.map(({ op }) => op.externalId))
    const threads: IngestStreamInsert[] = []
    const inserts: IngestMessageInsert[] = []
    const updates: IngestMessageUpdate[] = []
    const refWrites: IngestRefWrite[] = []
    const resolvePointer = (pointer: { kind: "user" | "channel"; externalId: string }) =>
      pointer.kind === "user"
        ? this.resolveUser(pointer.externalId)
        : (this.refs.get(refKey("container", pointer.externalId))?.recordId ?? null)

    for (const { index, op, containerId, authorId, recordId } of survivors) {
      const { contentJson, contentMarkdown } = resolveMessageContent(this.contents.get(index)!, resolvePointer)
      const row = this.messageRows.get(recordId)
      if (row) {
        updates.push({ id: recordId, contentJson, contentMarkdown, editedAt: op.editedAt })
        this.outbox.push({
          eventType: "message:edited",
          payload: {
            workspaceId: this.workspaceId,
            streamId: row.streamId,
            event: { payload: { messageId: recordId } },
          },
        })
      } else {
        const streamId = op.threadParentExternalId
          ? this.ensureThread(op.threadParentExternalId, containerId, appliedExternalIds, threads, refWrites)
          : containerId
        inserts.push({
          id: recordId,
          streamId,
          sequence: op.orderKey,
          authorId,
          contentJson,
          contentMarkdown,
          createdAt: op.createdAt,
          editedAt: op.editedAt,
        })
        this.outbox.push({
          eventType: "message:created",
          payload: {
            workspaceId: this.workspaceId,
            streamId,
            event: {
              id: eventId(),
              sequence: BigInt(op.orderKey),
              actorType: AuthorTypes.USER,
              actorId: authorId,
              payload: { messageId: recordId, contentMarkdown, contentJson, metadata: {} },
            },
          },
        })
        this.messageRows.set(recordId, { streamId, deleted: false })
        this.touchedStreamIds.add(streamId)
      }
      const write: IngestRefWrite = {
        kind: "message",
        externalId: op.externalId,
        recordId,
        state: "live",
        version: op.version,
        permalink: op.permalink,
      }
      refWrites.push(write)
      this.setRef(write, 0)
      this.applied(index, recordId)
    }

    await IngestRepository.insertStreams(this.tx, this.workspaceId, threads)
    await IngestRepository.insertMessages(this.tx, this.workspaceId, inserts)
    await IngestRepository.updateMessages(this.tx, this.workspaceId, updates)
    await this.writeRefs(refWrites)
  }

  /**
   * `orderKey` becomes `sequence`, which orders a stream and must not repeat in it. A new message whose position is
   * already held, in the database or earlier in this batch, is rejected rather than given a tied position.
   */
  private async withoutOrderKeyConflicts(candidates: MessageCandidate[]): Promise<MessageCandidate[]> {
    const existingStreamOf = ({ op, containerId }: MessageCandidate) =>
      op.threadParentExternalId
        ? (this.refs.get(refKey("thread", op.threadParentExternalId))?.recordId ?? null)
        : containerId
    const positionOf = (candidate: MessageCandidate) =>
      `${existingStreamOf(candidate) ?? refKey("thread", candidate.op.threadParentExternalId!)}:${candidate.op.orderKey}`
    const creates = candidates.filter(({ recordId }) => !this.messageRows.has(recordId))
    const held = await IngestRepository.findMessagesAtSequences(
      this.tx,
      this.workspaceId,
      creates.flatMap((candidate) => {
        const streamId = existingStreamOf(candidate)
        return streamId ? [{ streamId, sequence: candidate.op.orderKey }] : []
      })
    )
    const claimed = new Set<string>()
    const conflicting = new Set<number>()
    for (const candidate of creates) {
      const position = positionOf(candidate)
      if (held.has(position) || claimed.has(position)) {
        conflicting.add(candidate.index)
        this.rejected(candidate.index, "order_key_conflict")
      }
      claimed.add(position)
    }
    return candidates.filter(({ index }) => !conflicting.has(index))
  }

  /**
   * A reply's thread hangs off its parent message, which may not have arrived: the parent's ref is then minted as a
   * `reference` with no message row, and the parent's own upsert later lands under the same id.
   */
  private ensureThread(
    parentExternalId: string,
    containerId: string,
    appliedExternalIds: Set<string>,
    threads: IngestStreamInsert[],
    refWrites: IngestRefWrite[]
  ): string {
    const existing = this.refs.get(refKey("thread", parentExternalId))
    if (existing) return existing.recordId

    const parentId = this.messageRecordId(parentExternalId)
    if (!this.refs.has(refKey("message", parentExternalId)) && !appliedExternalIds.has(parentExternalId)) {
      const reference: IngestRefWrite = {
        kind: "message",
        externalId: parentExternalId,
        recordId: parentId,
        state: "reference",
        version: 0,
        permalink: null,
      }
      refWrites.push(reference)
      this.setRef(reference, 0)
    }

    const container = this.containerStreams.get(containerId)
    if (!container) throw new Error(`Container stream ${containerId} has a ref but no stream row`)
    const threadId = mintStreamId()
    threads.push({
      id: threadId,
      type: StreamTypes.THREAD,
      visibility: container.visibility,
      displayName: null,
      rootStreamId: container.rootStreamId ?? containerId,
      parentStreamId: containerId,
      parentAnchorId: parentId,
      createdBy: this.principal.keyId,
    })
    const thread: IngestRefWrite = {
      kind: "thread",
      externalId: parentExternalId,
      recordId: threadId,
      state: "live",
      version: 0,
      permalink: null,
    }
    refWrites.push(thread)
    this.setRef(thread, 0)
    return threadId
  }

  /**
   * A delete is terminal and wipes the message's text: it applies whatever its version, once; a message already
   * deleted answers stale.
   */
  private async applyDeletes(entries: Indexed<OpOf<"message.delete">>[]): Promise<void> {
    const deletions: Array<{ id: string; deletedAt: string }> = []
    const refWrites: IngestRefWrite[] = []
    for (const { index, op } of this.latest(entries, (op) => op.externalId)) {
      const ref = this.refs.get(refKey("message", op.externalId))
      if (ref?.state === "deleted") {
        this.stale(index)
        continue
      }
      const recordId = this.messageRecordId(op.externalId)
      const row = this.messageRows.get(recordId)
      if (row && !row.deleted) {
        deletions.push({ id: recordId, deletedAt: op.deletedAt })
        this.outbox.push({
          eventType: "message:deleted",
          payload: {
            workspaceId: this.workspaceId,
            streamId: row.streamId,
            messageId: recordId,
            deletedAt: op.deletedAt,
          },
        })
        row.deleted = true
        this.touchedStreamIds.add(row.streamId)
      }
      const write: IngestRefWrite = {
        kind: "message",
        externalId: op.externalId,
        recordId,
        state: "deleted",
        version: Math.max(op.version, ref?.externalVersion ?? 0),
        permalink: null,
      }
      refWrites.push(write)
      this.setRef(write, 0)
      this.applied(index, recordId)
    }
    await IngestRepository.markMessagesDeleted(this.tx, this.workspaceId, deletions)
    this.deletedMessageIds.push(...deletions.map((deletion) => deletion.id))
    await this.writeRefs(refWrites)
  }

  private async applyRevocations(
    userOps: Indexed<OpOf<"user.revoke_keys">>[],
    sourceOps: Indexed<OpOf<"source.revoke_keys">>[]
  ): Promise<void> {
    const revocations: Array<{ userId: string; createdBefore: string }> = []
    for (const { index, op } of userOps) {
      const userId = this.resolveUser(op.externalId)
      if (!userId) {
        this.rejected(index, "unknown_author")
        continue
      }
      revocations.push({ userId, createdBefore: op.occurredAt })
      this.applied(index, userId)
    }
    await PersonalKeyRepository.revokeForUsers(this.tx, this.workspaceId, revocations)

    if (sourceOps.length === 0) return
    const latest = sourceOps.reduce((a, b) => (Date.parse(b.op.occurredAt) > Date.parse(a.op.occurredAt) ? b : a))
    await PersonalKeyRepository.revokeForSource(this.tx, this.workspaceId, this.source, latest.op.occurredAt)
    for (const { index } of sourceOps) this.applied(index, null)
  }
}
