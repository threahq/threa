import { afterAll, beforeAll, beforeEach, describe, expect, setSystemTime, test } from "bun:test"
import { sql } from "@threahq/backend-common"
import type { TestDatabase } from "@threahq/backend-common/test-database"
import { INGEST_MAX_MARKDOWN_CHARS, ingestOpSchema, type IngestOp } from "@threahq/types"
import { ChannelMirror, SlackChannelRepository } from "../src/mirror/channels"
import { InstallationMirror } from "../src/mirror/installation"
import { UserMirror } from "../src/mirror/users"
import { authorizedUserIds, SlackEventNormalizer } from "../src/normalize/events"
import { messageUpsertOp } from "../src/normalize/message"
import { toBatches } from "../src/normalize/ops"
import { IngestPlanner, type IngestPlan, type PlanResult } from "../src/normalize/plan"
import { ChannelAllowlist } from "../src/slack/allowlist"
import { SlackClient } from "../src/slack/client"
import { MethodLimiter, SLACK_METHOD_SPACING_MS } from "../src/slack/limiter"
import { SlackTokenSession } from "../src/slack/tokens"
import type { SlackMessage, SlackMethod } from "../src/slack/types"
import { createBridgeTestDatabase, SYNTHETIC_SLACK, SYNTHETIC_TENANT_ID } from "./app"
import { startFakeSlack, type FakeSlack } from "./support/fake-slack"
import {
  installSyntheticTokens,
  routeSyntheticWorkspace,
  syntheticToken,
  SYNTHETIC_TEAM_URL,
  type SyntheticWorkspace,
} from "./support/synthetic-workspace"

const READ_AT = new Date("2026-12-06T12:00:00.000Z")
const READ_VERSION = 1_796_558_400_000_000

const ADA = {
  op: "author.upsert",
  externalId: "U0SYNTHA1",
  externalTeamId: "T0SYNTH00",
  name: "Ada",
  timezone: "Europe/Stockholm",
  locale: "en-US",
  guest: false,
  external: false,
  deactivated: false,
  version: 1764000001,
} satisfies IngestOp
const GENERAL = {
  op: "container.upsert",
  externalId: "C0SYNTH01",
  kind: "channel",
  visibility: "public",
  name: "general",
  external: false,
  version: READ_VERSION,
} satisfies IngestOp
const HELLO = {
  op: "message.upsert",
  externalId: "C0SYNTH01:1765000000.000100",
  containerExternalId: "C0SYNTH01",
  threadParentExternalId: null,
  authorExternalId: "U0SYNTHA1",
  createdAt: "2025-12-06T05:46:40.000Z",
  editedAt: null,
  orderKey: 1765000000000100,
  markdown: "Synthetic hello from the general channel",
  permalink: "https://synthetic-team.slack.com/archives/C0SYNTH01/p1765000000000100",
  version: 1765000000000100,
} satisfies IngestOp

const NO_ACK_EFFECTS = { authors: [], channels: [], retiredTokens: [] }

const zeroSpacing = Object.fromEntries(Object.keys(SLACK_METHOD_SPACING_MS).map((method) => [method, 0])) as Record<
  SlackMethod,
  number
>

async function fixture(name: string): Promise<Record<string, unknown>> {
  return Bun.file(new URL(`./fixtures/events/${name}.json`, import.meta.url)).json()
}

function withEvent(payload: Record<string, unknown>, changes: Record<string, unknown>): Record<string, unknown> {
  return { ...payload, event: { ...(payload.event as Record<string, unknown>), ...changes } }
}

/** The plan's ops, each valid for the ingest contract. */
function opsOf(result: PlanResult): IngestOp[] {
  if (result.kind !== "deliver") throw new Error(`Expected ops, got skip: ${result.reason}`)
  for (const op of result.plan.ops) ingestOpSchema.parse(op)
  return result.plan.ops
}

function planOf(result: PlanResult): IngestPlan {
  if (result.kind !== "deliver") throw new Error(`Expected ops, got skip: ${result.reason}`)
  return result.plan
}

describe("Slack event normalizer", () => {
  let db: TestDatabase
  let fakeSlack: FakeSlack
  let workspace: SyntheticWorkspace
  let users: UserMirror
  let channels: ChannelMirror
  let planner: IngestPlanner
  let normalizer: SlackEventNormalizer

  const session = (payload: Record<string, unknown> = {}) =>
    new SlackTokenSession(
      { pool: db.pool, tenantId: SYNTHETIC_TENANT_ID, tokenSecret: SYNTHETIC_SLACK.tokenSecret },
      authorizedUserIds(payload)
    )
  const planEvent = (payload: Record<string, unknown>) => normalizer.plan(session(payload), payload)

  beforeAll(async () => {
    db = await createBridgeTestDatabase("normalize")
    fakeSlack = startFakeSlack()
    const slack = new SlackClient({
      baseUrl: fakeSlack.baseUrl,
      limiter: new MethodLimiter({ spacingMs: zeroSpacing }),
    })
    const deps = { pool: db.pool, slack, tenantId: SYNTHETIC_TENANT_ID }
    users = new UserMirror(deps)
    channels = new ChannelMirror(deps)
    const channelAllowlist = new ChannelAllowlist(null)
    planner = new IngestPlanner({ users, channels, installation: new InstallationMirror(deps), channelAllowlist })
    normalizer = new SlackEventNormalizer({ planner, channelAllowlist })
    await installSyntheticTokens(db.pool, ["U0SYNTHA1", "U0SYNTHA2"])
  })

  afterAll(async () => {
    setSystemTime()
    await fakeSlack?.stop()
    await db?.cleanup()
  })

  beforeEach(async () => {
    setSystemTime(READ_AT)
    workspace = routeSyntheticWorkspace(fakeSlack)
    fakeSlack.calls.length = 0
    await db.pool.query(sql`TRUNCATE slack_users, slack_channels, slack_installation`)
  })

  test("4. message_changed re-upserts the message at its edit's version, keeping its order key", async () => {
    expect(opsOf(await planEvent(await fixture("message_changed")))).toEqual([
      ADA,
      GENERAL,
      {
        ...HELLO,
        editedAt: "2025-12-06T05:51:40.000Z",
        markdown: "Synthetic hello from the general channel, edited",
        version: 1765000300000000,
      },
    ])
  })

  test("5. message_deleted deletes at the deletion's version without asking Slack anything", async () => {
    const result = await planEvent(await fixture("message_deleted"))
    expect({ plan: planOf(result), calls: fakeSlack.calls }).toEqual({
      plan: {
        ops: [
          {
            op: "message.delete",
            externalId: "C0SYNTH01:1765000000.000100",
            containerExternalId: "C0SYNTH01",
            deletedAt: "2025-12-06T05:53:20.000Z",
            version: 1765000400000500,
          },
        ],
        acked: NO_ACK_EFFECTS,
      },
      calls: [],
    })
  })

  test("7. a message from a DM or group DM is skipped not_a_channel without asking Slack anything", async () => {
    const dm = { channel: "D0SYNTH01", channel_type: "im" }
    const groupDm = { channel: "G0SYNTH09", channel_type: "mpim" }
    const results = {
      dm: await planEvent(withEvent(await fixture("message"), dm)),
      groupDm: await planEvent(withEvent(await fixture("message"), groupDm)),
      dmEdit: await planEvent(withEvent(await fixture("message_changed"), dm)),
      groupDmDelete: await planEvent(withEvent(await fixture("message_deleted"), groupDm)),
    }
    const skipped: PlanResult = { kind: "skip", reason: "not_a_channel" }
    expect({ results, calls: fakeSlack.calls }).toEqual({
      results: { dm: skipped, groupDm: skipped, dmEdit: skipped, groupDmDelete: skipped },
      calls: [],
    })
  })

  test("8. a Slack Connect channel goes to memory as external, and its other-team author is external", async () => {
    expect(opsOf(await planEvent(await fixture("message_ext_shared")))).toEqual([
      {
        ...ADA,
        externalId: "U0SYNTHX1",
        externalTeamId: "T0OTHER00",
        name: "Xan",
        timezone: null,
        external: true,
        version: 1764000004,
      },
      { ...GENERAL, externalId: "C0SYNTH04", name: "partners", external: true },
      {
        ...HELLO,
        externalId: "C0SYNTH04:1765000900.001000",
        containerExternalId: "C0SYNTH04",
        authorExternalId: "U0SYNTHX1",
        createdAt: "2025-12-06T06:01:40.001Z",
        orderKey: 1765000900001000,
        markdown: "Hello from the partner side",
        permalink: "https://synthetic-team.slack.com/archives/C0SYNTH04/p1765000900001000",
        version: 1765000900001000,
      },
    ])
  })

  test("9. member_left_channel on a private channel sends a fresh member set of its people, not its bots", async () => {
    workspace.members.set("C0SYNTH03", ["U0SYNTHA1", "U0SYNTHB1"])
    const plan = planOf(await planEvent(await fixture("member_left_channel")))
    expect(plan.ops).toEqual([
      ADA,
      {
        op: "container.upsert",
        externalId: "C0SYNTH03",
        kind: "channel",
        visibility: "private",
        name: "secret-plans",
        external: false,
        version: READ_VERSION,
      },
      { op: "container.members.set", externalId: "C0SYNTH03", memberExternalIds: ["U0SYNTHA1"], version: READ_VERSION },
    ])
    expect(plan.acked.authors).toEqual([{ slackUserId: "U0SYNTHA1", version: 1764000001 }])
  })

  test("16. a history message and its event yield the same ops and versions", async () => {
    const reply = opsOf(await planEvent(await fixture("message_reply")))
    const edited = opsOf(await planEvent(await fixture("message_changed")))
    await db.pool.query(sql`TRUNCATE slack_users, slack_channels, slack_installation`)

    // conversations.replies items: no channel, event_ts or channel_type (/reference/methods/conversations.replies).
    const historyReply: SlackMessage = {
      type: "message",
      user: "U0SYNTHA2",
      text: "Thanks <@U0SYNTHA1>, the notes are in <#C0SYNTH02|ops> and *bold* too",
      ts: "1765000100.000200",
      thread_ts: "1765000000.000100",
      parent_user_id: "U0SYNTHA1",
    }
    const historyReplyPlan = await planner.planMessages(session(), "C0SYNTH01", [historyReply])
    await db.pool.query(sql`TRUNCATE slack_users, slack_channels, slack_installation`)
    const historyEdited: SlackMessage = {
      type: "message",
      user: "U0SYNTHA1",
      text: "Synthetic hello from the general channel, edited",
      ts: "1765000000.000100",
      thread_ts: "1765000000.000100",
      reply_count: 1,
      edited: { user: "U0SYNTHA1", ts: "1765000300.000000" },
    }
    const historyEditedPlan = await planner.planMessages(session(), "C0SYNTH01", [historyEdited])

    expect({ reply: historyReplyPlan.plan?.ops, edited: historyEditedPlan.plan?.ops }).toEqual({ reply, edited })
  })

  test("18. a token Slack reports dead is skipped for the next one and its user's keys revoked", async () => {
    workspace.deadTokens.add(syntheticToken("U0SYNTHA1"))
    const plan = planOf(await planEvent(await fixture("message")))
    expect(plan).toEqual({
      ops: [
        ADA,
        GENERAL,
        HELLO,
        { op: "user.revoke_keys", externalId: "U0SYNTHA1", occurredAt: READ_AT.toISOString() },
      ],
      acked: {
        authors: [{ slackUserId: "U0SYNTHA1", version: 1764000001 }],
        channels: [
          {
            conversation: { channelId: "C0SYNTH01", isPrivate: false, isExtShared: false, name: "general" },
            version: READ_VERSION,
            readAt: READ_AT,
            memberIds: null,
          },
        ],
        retiredTokens: [{ slackUserId: "U0SYNTHA1", version: expect.any(Number) }],
      },
    })
    expect(fakeSlack.callsOf("conversations.info").map((call) => call.token)).toEqual([
      syntheticToken("U0SYNTHA1"),
      syntheticToken("U0SYNTHA2"),
    ])
  })

  test("should show a mentioned private channel by id, not name, when the message is in another conversation", async () => {
    const mirrored = (channelId: string, name: string, isPrivate: boolean) => ({
      conversation: { channelId, name, isPrivate, isExtShared: false },
      version: READ_VERSION,
      readAt: READ_AT,
      memberIds: null,
    })
    await SlackChannelRepository.upsertMany(db.pool, SYNTHETIC_TENANT_ID, [
      mirrored("C0SYNTH02", "ops", false),
      mirrored("C0SYNTH03", "secret-plans", true),
    ])

    const ops = opsOf(
      await planEvent(withEvent(await fixture("message"), { text: "see <#C0SYNTH02> and <#C0SYNTH03>" }))
    )

    expect(ops.find((op) => op.op === "message.upsert")).toEqual({
      ...HELLO,
      markdown: "see [#ops](channel:C0SYNTH02) and [#C0SYNTH03](channel:C0SYNTH03)",
    })
  })

  test("22. a channel made private or public sends its container fresh, with members while private", async () => {
    const madePrivate = withEvent(await fixture("message"), {
      subtype: "channel_convert_to_private",
      text: "made this channel *private*. Now, it can only be viewed or joined by invitation.",
      channel_type: "group",
    })
    workspace.channels.set("C0SYNTH01", { ...workspace.channels.get("C0SYNTH01")!, is_private: true })
    workspace.members.set("C0SYNTH01", ["U0SYNTHA1"])
    const privateOps = opsOf(await planEvent(madePrivate))

    const madePublic = withEvent(await fixture("message"), {
      subtype: "channel_convert_to_public",
      text: "made this channel public.",
    })
    workspace.channels.set("C0SYNTH01", { ...workspace.channels.get("C0SYNTH01")!, is_private: false })
    const publicOps = opsOf(await planEvent(madePublic))

    expect({ privateOps, publicOps }).toEqual({
      privateOps: [
        ADA,
        { ...GENERAL, visibility: "private" },
        {
          op: "container.members.set",
          externalId: "C0SYNTH01",
          memberExternalIds: ["U0SYNTHA1"],
          version: READ_VERSION,
        },
      ],
      publicOps: [GENERAL],
    })
  })
})

describe("normalizer units", () => {
  test("25. markdown over the ingest limit is cut at the limit, never inside a surrogate pair", () => {
    const op = messageUpsertOp({
      channelId: "C0SYNTH01",
      message: {
        type: "message",
        user: "U0SYNTHA1",
        ts: "1765000000.000100",
        text: `${"a".repeat(39_999)}😀 and more`,
      },
      authorId: "U0SYNTHA1",
      teamUrl: SYNTHETIC_TEAM_URL,
      names: { user: () => null, channel: () => null },
    })
    expect({ length: op?.markdown.length, valid: ingestOpSchema.safeParse(op).success }).toEqual({
      length: INGEST_MAX_MARKDOWN_CHARS - 1,
      valid: true,
    })
  })

  test("26. batches follow memory's apply order, keep each op's index and respect both limits", () => {
    const author = (id: string): IngestOp => ({ ...ADA, externalId: id })
    const ops: IngestOp[] = [
      HELLO,
      author("U0SYNTHA1"),
      { op: "container.members.set", externalId: "C0SYNTH03", memberExternalIds: ["U0SYNTHA1"], version: 1 },
      author("U0SYNTHA2"),
      { op: "source.revoke_keys", occurredAt: READ_AT.toISOString() },
    ]
    const indexes = (batches: ReturnType<typeof toBatches>) => batches.map((batch) => batch.map((entry) => entry.index))
    expect({
      byCount: indexes(toBatches(ops, { maxOps: 2, maxBytes: 1_000_000 })),
      bySize: indexes(toBatches(ops, { maxOps: 500, maxBytes: 1 })),
    }).toEqual({
      byCount: [[1, 3], [2, 0], [4]],
      bySize: [[1], [3], [2], [0], [4]],
    })
  })
})
