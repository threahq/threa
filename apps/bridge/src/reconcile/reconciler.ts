import type { Pool } from "pg"
import { logger } from "@threahq/backend-common"
import { conversationFromSlack, type ChannelMirror } from "../mirror/channels"
import { SlackInstallationRepository } from "../mirror/installation"
import type { ChannelRemovals } from "../mirror/removals"
import type { UserMirror } from "../mirror/users"
import { isTombstone } from "../normalize/message"
import { conversationVisibility, microsToSlackTs, slackTsToMicros, type ConversationFields } from "../normalize/ops"
import type { IngestPlan, IngestPlanner } from "../normalize/plan"
import type { ChannelAllowlist } from "../slack/allowlist"
import { SlackApiError, SlackHttpError, type SlackClient } from "../slack/client"
import { SlackTokenSession } from "../slack/tokens"
import type { SlackMessage, SlackUser } from "../slack/types"
import type { PlanDelivery } from "../target/deliver"
import type { IngestTarget } from "../target/target"
import { ConversationCursorRepository, ThreadCursorRepository, type ConversationCursor } from "./cursors"

/** How far behind the high-water mark each walk starts again: edits whose events Slack lost heal within a day. */
const OVERLAP_MICROS = 24 * 60 * 60 * 1_000_000
/** How far back a conversation with no acknowledged page is read: the install backfill. */
export const BACKFILL_MICROS = 30 * 24 * 60 * 60 * 1_000_000
/**
 * How often a walk reads the whole backfill window again: a reply to a thread quiet for over a day, or an edit to an
 * older message, whose event Slack lost, heals within this.
 */
const DEEP_WALK_INTERVAL_MS = 24 * 60 * 60 * 1000
const USERS_SYNC_INTERVAL_MS = 6 * 60 * 60 * 1000

interface ReconcilerDeps {
  pool: Pool
  tenantId: string
  tokenSecret: string
  slack: SlackClient
  planner: IngestPlanner
  delivery: PlanDelivery
  users: UserMirror
  channels: ChannelMirror
  target: IngestTarget
  channelAllowlist: ChannelAllowlist
  removals: ChannelRemovals
}

/** A conversation as `users.conversations` listed it, with the installed user whose token listed it first. */
interface ListedConversation {
  slackUserId: string
  conversation: ConversationFields
}

const tsMicros = (ts: string) => slackTsToMicros(ts)

/**
 * A message newer than the high-water mark the walk started from, or one changed since: anything at or below it and
 * unchanged is in memory. A tombstone keeps no `edited`, so it is always sent again: it heals a delete whose event was
 * lost.
 */
function isNewOrEdited(message: SlackMessage, highWaterTs: string | null): boolean {
  return (
    highWaterTs === null ||
    tsMicros(message.ts) > tsMicros(highWaterTs) ||
    message.edited !== undefined ||
    isTombstone(message)
  )
}

function isThreadParent(message: SlackMessage): message is SlackMessage & { latest_reply: string } {
  return message.thread_ts === message.ts && message.latest_reply !== undefined
}

/** A Slack read failed for this conversation or user alone; the next pass tries again. */
function isSlackFailure(error: unknown): error is SlackApiError | SlackHttpError {
  return error instanceof SlackApiError || error instanceof SlackHttpError
}

/**
 * Heals what the Events API lost, and backfills an install, by reading history the way the event worker reads one
 * message: each page goes through the planner and the delivery, and a cursor moves only once memory acknowledged the
 * page, a message it refused for good dropped from it. Never infers a delete from a message missing in history (a
 * delete is terminal and only Slack says so: an event, or a tombstone standing in a deleted thread parent's place).
 *
 * A walk reads a conversation's history between its floor (the high-water mark less a day; 30 days back for a
 * conversation without one, and once a day for every other) and now, holding every page and delivering nothing, then
 * sends what is new or edited since the high-water mark oldest page first, because memory places each message after
 * the ones older than it. Each page goes out with the threads of its parents,
 * and once memory acknowledged both the high-water mark moves to the page's newest message: everything at or below it
 * is in memory, so a walk cut short by a crash, a redeploy or memory being down leaves the next walk to start from it.
 * Threads are walked oldest reply first and keep their own cursor.
 */
export class Reconciler {
  private reconciling = false

  constructor(private readonly deps: ReconcilerDeps) {}

  /**
   * `slack.reconcile`: the conversations taken off or put back on the allowlist, every conversation any installed
   * user is in, plus the directory every six hours.
   */
  async reconcile(): Promise<void> {
    if (this.reconciling) {
      logger.info("A reconcile pass is already running in this process; skipping this one")
      return
    }
    this.reconciling = true
    try {
      await this.deps.removals.run()
      const session = this.session([])
      await this.syncUsers(session)
      const conversations = await this.discover(session, await session.userIds())
      await this.flushRevocations(session)
      const failed = await this.syncConversations(conversations)
      const summary = { conversations: conversations.size, failed }
      if (failed === 0) logger.info(summary, "Reconcile pass finished")
      else logger.warn(summary, "Reconcile pass finished with failed conversations; the next pass retries them")
    } finally {
      this.reconciling = false
    }
  }

  /**
   * `slack.backfill`: the installer's author first, so memory knows them before any message names them, then every
   * conversation they are in. Re-entrant: each conversation is read again from its high-water mark less a day.
   */
  async backfill(slackUserId: string): Promise<void> {
    if (!(await this.deliverInstaller(slackUserId))) return
    const session = this.session([slackUserId])
    await this.syncUsers(session)
    const conversations = await this.discover(session, [slackUserId])
    await this.flushRevocations(session)
    const failed = await this.syncConversations(conversations)
    if (failed > 0) {
      throw new Error(`Backfill of ${slackUserId} failed in ${failed} of ${conversations.size} conversations`)
    }
  }

  /**
   * Delivers an installer's author, read with their own token, so memory knows them before any message names them or a
   * sign-in vouches for them. Answers their profile; null when their token no longer works. Throws when memory refuses
   * the author or cannot be reached.
   */
  async deliverInstaller(slackUserId: string): Promise<SlackUser | null> {
    const session = this.session([slackUserId])
    const installer = await session.withUserToken(slackUserId, ({ token }) =>
      this.deps.slack.usersInfo(token, slackUserId)
    )
    if (!installer) {
      logger.warn({ slackUserId }, "The installer's token no longer works")
      await this.flushRevocations(session)
      return null
    }
    const author = await this.deps.planner.planAuthor(session, installer)
    if (author.kind === "deliver") {
      const outcome = await this.deps.delivery.deliver(session, author.plan)
      if (outcome.kind === "dead") {
        throw new Error(
          `Memory refused the installer ${slackUserId}: ${outcome.code} ${JSON.stringify(outcome.details)}`
        )
      }
    }
    return installer
  }

  private session(preferredUserIds: string[]): SlackTokenSession {
    return new SlackTokenSession(
      { pool: this.deps.pool, tenantId: this.deps.tenantId, tokenSecret: this.deps.tokenSecret },
      preferredUserIds
    )
  }

  /**
   * The allowed conversations each user's own token lists, each as the first user that listed it saw it. Nothing else
   * in a pass reads a conversation, so one left out here is not read at all.
   */
  private async discover(session: SlackTokenSession, slackUserIds: string[]): Promise<Map<string, ListedConversation>> {
    const conversations = new Map<string, ListedConversation>()
    for (const slackUserId of slackUserIds) {
      try {
        await session.withUserToken(slackUserId, async ({ token }) => {
          let cursor: string | null = null
          do {
            const page = await this.deps.slack.usersConversations(token, cursor)
            for (const listed of page.items) {
              if (!conversations.has(listed.id) && this.deps.channelAllowlist.allows(listed.id)) {
                conversations.set(listed.id, { slackUserId, conversation: conversationFromSlack(listed) })
              }
            }
            cursor = page.nextCursor
          } while (cursor !== null)
        })
      } catch (error) {
        if (!isSlackFailure(error)) throw error
        logger.warn({ slackUserId, err: error }, "Listing a user's conversations failed; the next pass tries again")
      }
    }
    return conversations
  }

  /**
   * Every conversation's container first, then memory's off list, then the history and threads of each conversation
   * memory has on. The list is read after the containers so a conversation memory switches off as it arrives is
   * already in it. An off conversation is paused: nothing of it is read and its cursor stays, so switched on it goes on
   * from there. Without the list no history is read, and each conversation that would have been read counts as
   * failed. One conversation that fails ends alone and the rest go on. Answers how many failed.
   */
  private async syncConversations(conversations: Map<string, ListedConversation>): Promise<number> {
    let failed = 0
    const ready: Array<[string, ListedConversation]> = []
    for (const [channelId, listed] of conversations) {
      const synced = await this.inConversation(channelId, listed, (session) =>
        this.syncContainer(session, channelId, listed.conversation)
      )
      if (synced === null) failed += 1
      else if (synced) ready.push([channelId, listed])
    }

    let off: Set<string>
    try {
      off = new Set(await this.deps.target.listOffContainers())
    } catch (error) {
      logger.error({ err: error }, "Memory's off list could not be read; no history is read this pass")
      return failed + ready.length
    }
    for (const [channelId, listed] of ready) {
      if (off.has(channelId)) continue
      const synced = await this.inConversation(channelId, listed, (session) => this.syncHistory(session, channelId))
      if (synced === null) failed += 1
    }
    return failed
  }

  /**
   * Runs one conversation's work with a session preferring the user who listed it. Any error ends this conversation
   * only, with its cursor where the last acknowledged page left it; null when that happened.
   */
  private async inConversation<T>(
    channelId: string,
    listed: ListedConversation,
    work: (session: SlackTokenSession) => Promise<T>
  ): Promise<T | null> {
    const session = this.session([listed.slackUserId])
    try {
      try {
        return await work(session)
      } finally {
        await this.flushRevocations(session)
      }
    } catch (error) {
      logger.error({ channelId, err: error }, "Syncing a conversation failed; the next pass tries it again")
      return null
    }
  }

  /**
   * Reads the conversation when the mirror lacks it (so memory can list and switch it before any history is read),
   * when the listing's visibility or sharing differs from the mirror's (a channel made private or public, or shared
   * with another organization, which memory must learn before any more history goes out), or when a non-public
   * conversation's member snapshot is six hours old (membership events can be lost too). False when memory refused
   * the fresh container, so no history goes out under the old one.
   */
  private async syncContainer(
    session: SlackTokenSession,
    channelId: string,
    listed: ConversationFields
  ): Promise<boolean> {
    const mirrored = await this.deps.channels.find(channelId)
    if (mirrored) {
      const visibility = conversationVisibility(mirrored)
      const converted = visibility !== conversationVisibility(listed) || mirrored.isExtShared !== listed.isExtShared
      if (!converted && (visibility === "public" || this.deps.channels.isFresh(mirrored))) return true
    }
    const result = await this.deps.planner.planContainer(session, channelId)
    return result.kind === "skip" || (await this.delivered(session, result.plan, { channelId, what: "container" }))
  }

  private async syncHistory(session: SlackTokenSession, channelId: string): Promise<void> {
    const { pool, tenantId } = this.deps
    let cursor: ConversationCursor = await ConversationCursorRepository.ensure(pool, tenantId, channelId)
    const startedAtTs = cursor.historyTs
    const backfillFloorMicros = Date.now() * 1000 - BACKFILL_MICROS
    const overlapFloorMicros = startedAtTs === null ? backfillFloorMicros : tsMicros(startedAtTs) - OVERLAP_MICROS
    const deep =
      startedAtTs === null ||
      cursor.deepWalkedAt === null ||
      Date.now() - cursor.deepWalkedAt.getTime() >= DEEP_WALK_INTERVAL_MS
    const floorTs = microsToSlackTs(deep ? Math.min(backfillFloorMicros, overlapFloorMicros) : overlapFloorMicros)
    // Threads are read again when a parent says they have a reply memory lacks, or when their latest reply is within
    // the overlap, which heals recent edits.
    const threadFloorTs = microsToSlackTs(overlapFloorMicros)
    const pages = await this.readHistory(session, channelId, floorTs)
    if (!pages) {
      logger.info({ channelId }, "No installed user can read this conversation any more; its cursor stays")
      return
    }
    const threadsChecked = new Set<string>()

    for (const [index, ascending] of pages.entries()) {
      const kept = ascending.filter((message) => isNewOrEdited(message, startedAtTs))
      if (!(await this.deliverPage(session, channelId, kept, { channelId, what: "history" }))) return

      const parents = ascending.filter(isThreadParent)
      const threadCursors = await ThreadCursorRepository.findMany(
        pool,
        tenantId,
        channelId,
        parents.map((parent) => parent.ts)
      )
      for (const parent of parents) {
        threadsChecked.add(parent.ts)
        const stored = threadCursors.get(parent.ts) ?? null
        const quiet =
          stored !== null &&
          tsMicros(parent.latest_reply) <= tsMicros(stored) &&
          tsMicros(stored) <= tsMicros(threadFloorTs)
        if (quiet) continue
        if (!(await this.syncThread(session, channelId, parent.ts, stored))) return
      }

      const moved = await ConversationCursorRepository.advance(pool, {
        tenantId,
        channelId,
        expectedVersion: cursor.version,
        historyTs: this.highWater([cursor.historyTs, ascending.at(-1)?.ts ?? null]),
        walkFinished: index === pages.length - 1,
        deep,
      })
      if (!moved) {
        logger.info({ channelId }, "Another walk moved this conversation's cursor first; leaving it to that walk")
        return
      }
      cursor = moved
    }

    // A reply to a thread whose parent is older than the floor never surfaces in history; threads that had a reply
    // inside the overlap are read again, which also heals their recent edits.
    const active = await ThreadCursorRepository.listRepliedSince(pool, tenantId, channelId, threadFloorTs)
    for (const [threadTs, stored] of active) {
      if (threadsChecked.has(threadTs)) continue
      if (!(await this.syncThread(session, channelId, threadTs, stored))) return
    }
  }

  /**
   * Every page of history after `floorTs`, read newest first as Slack serves them and returned oldest page first, each
   * page ascending. Always at least one page, so a walk over an empty window still ends. Null when no installed user
   * can read the conversation.
   */
  private async readHistory(
    session: SlackTokenSession,
    channelId: string,
    floorTs: string
  ): Promise<SlackMessage[][] | null> {
    const pages: SlackMessage[][] = []
    let latest: string | undefined
    for (;;) {
      const page = await session.withToken(({ token }) =>
        this.deps.slack.conversationsHistory(token, { channel: channelId, oldest: floorTs, latest, cursor: null })
      )
      if (!page) return null
      const ascending = [...page.items].reverse()
      pages.unshift(ascending)
      const oldest = ascending[0]
      if (page.nextCursor === null || !oldest) return pages
      latest = oldest.ts
    }
  }

  /**
   * A thread's replies after its cursor less the overlap, page by page; false when memory refused a page. A thread Slack
   * no longer knows (its parent and every reply deleted) loses its cursor, so no later walk asks for it again.
   */
  private async syncThread(
    session: SlackTokenSession,
    channelId: string,
    threadTs: string,
    storedTs: string | null
  ): Promise<boolean> {
    const oldest = storedTs === null ? undefined : microsToSlackTs(tsMicros(storedTs) - OVERLAP_MICROS)
    let latestReplyTs = storedTs
    let cursor: string | null = null
    do {
      let page
      try {
        page = await session.withToken(({ token }) =>
          this.deps.slack.conversationsReplies(token, { channel: channelId, ts: threadTs, oldest, cursor })
        )
      } catch (error) {
        if (!(error instanceof SlackApiError && error.code === "thread_not_found")) throw error
        await ThreadCursorRepository.remove(this.deps.pool, this.deps.tenantId, channelId, threadTs)
        return true
      }
      if (!page) return false
      const replies = page.items.filter((message) => message.ts !== threadTs)
      const kept = replies.filter((message) => isNewOrEdited(message, storedTs))
      if (!(await this.deliverPage(session, channelId, kept, { channelId, threadTs, what: "replies" }))) return false
      const newest = this.highWater([latestReplyTs, ...replies.map((reply) => reply.ts)])
      if (newest !== null && newest !== latestReplyTs) {
        await ThreadCursorRepository.advance(this.deps.pool, {
          tenantId: this.deps.tenantId,
          channelId,
          threadTs,
          latestReplyTs: newest,
        })
        latestReplyTs = newest
      }
      cursor = page.nextCursor
    } while (cursor !== null)
    return true
  }

  /** The directory, at most every six hours: profile changes and deactivations whose `user_change` was lost. */
  private async syncUsers(session: SlackTokenSession): Promise<void> {
    const { pool, tenantId } = this.deps
    const syncedAt = await SlackInstallationRepository.findUsersSyncedAt(pool, tenantId)
    if (syncedAt && Date.now() - syncedAt.getTime() < USERS_SYNC_INTERVAL_MS) return
    const startedAt = new Date()
    try {
      const listed = await session.withToken(async ({ token }) => {
        let cursor: string | null = null
        do {
          const page = await this.deps.slack.usersList(token, cursor)
          await this.deps.users.record(page.items)
          cursor = page.nextCursor
        } while (cursor !== null)
        return true
      })
      if (!listed) return
    } catch (error) {
      if (!isSlackFailure(error)) throw error
      logger.warn({ err: error }, "Listing the Slack directory failed; the next pass tries again")
      return
    }
    // An author memory refuses stays owed, so the next sync, or a message naming them, sends it again.
    const plan = await this.deps.planner.planChangedAuthors(session)
    if (plan) await this.delivered(session, plan, { what: "authors" })
    await SlackInstallationRepository.markUsersSynced(pool, tenantId, startedAt)
  }

  /** Revokes the keys of users whose token Slack reported dead during work that delivered nothing else. */
  private async flushRevocations(session: SlackTokenSession): Promise<void> {
    const plan = this.deps.planner.planRevocations(session)
    if (plan) await this.delivered(session, plan, { what: "revocations" })
  }

  /**
   * A page of history or replies through the planner and the delivery. A message memory refuses for good is logged and
   * dropped, so one bad message cannot hold a conversation back: a refused page goes out again one message at a time,
   * which finds it and delivers the rest. False when the caller's cursor must stay before the page: memory switched the
   * conversation off mid-walk, and a later walk reads the page again once it is on. Its deletes and revocations go out
   * either way. Memory being down or unreachable throws, and the next pass sends the page again.
   */
  private async deliverPage(
    session: SlackTokenSession,
    channelId: string,
    messages: SlackMessage[],
    context: Record<string, string>
  ): Promise<boolean> {
    if (messages.length === 0) return true
    const { plan } = await this.deps.planner.planMessages(session, channelId, messages)
    if (plan === null) return true
    const outcome = await this.deps.delivery.deliver(session, plan)
    if (outcome.kind === "delivered") return true
    if (outcome.kind === "off") {
      logger.info(context, "Memory has switched this conversation off; its cursor stays")
      return false
    }
    if (messages.length > 1) {
      for (const message of messages) {
        if (!(await this.deliverPage(session, channelId, [message], context))) return false
      }
      return true
    }
    logger.error(
      { ...context, ts: messages[0]!.ts, code: outcome.code, details: outcome.details },
      "Memory refused a reconciled message for good; it is dropped and the walk goes on"
    )
    return true
  }

  /** Delivers; a refusal is logged and leaves the caller's cursor where it is, so a later pass sends it again. */
  private async delivered(
    session: SlackTokenSession,
    plan: IngestPlan,
    context: Record<string, string>
  ): Promise<boolean> {
    const outcome = await this.deps.delivery.deliver(session, plan)
    if (outcome.kind === "delivered") return true
    if (outcome.kind === "off") {
      logger.info(context, "Memory has switched this conversation off; its cursor stays")
      return false
    }
    logger.error(
      { ...context, code: outcome.code, details: outcome.details },
      "Memory refused reconciled work; a later pass sends it again"
    )
    return false
  }

  private highWater(candidates: Array<string | null>): string | null {
    let best: string | null = null
    for (const ts of candidates) {
      if (ts !== null && (best === null || tsMicros(ts) > tsMicros(best))) best = ts
    }
    return best
  }
}
