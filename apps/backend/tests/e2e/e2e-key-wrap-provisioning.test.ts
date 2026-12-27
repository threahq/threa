import { afterEach, describe, expect, mock, setDefaultTimeout, spyOn, test } from "bun:test"
import { BotTraits, WORKSPACE_PERMISSION_SCOPES } from "@threahq/types"
import { botApiPost, createBot, createBotKey, createWorkspace, loginAs, TestClient } from "../client"
import { bytesToBase64, exportPublicKey, generateKeyPair } from "../../../../extensions/bot-runtime-client/src/crypto"
import { mintStreamKeyWraps } from "../../../../extensions/bot-runtime-client/src/sealed"
import { StreamE2eKeyWrapsRepository } from "../../src/features/e2e-streams"
import { createTestServerPool } from "../integration/setup"

setDefaultTimeout(120_000)

const testRunId = Math.random().toString(36).substring(7)

async function publicKeyBase64(): Promise<string> {
  const pair = await generateKeyPair()
  return bytesToBase64(await exportPublicKey(pair.publicKey))
}

afterEach(() => mock.restore())

describe("E2E key-wrap provisioning", () => {
  test("should 409 the second of two concurrent wrap provisions and keep only the first key's wraps", async () => {
    const client = new TestClient()
    await loginAs(client, `wrap-race-${testRunId}@test.com`, "Wrap Race Owner")
    const workspace = await createWorkspace(client, `Wrap Race ${testRunId}`)
    const bot = await createBot(client, workspace.id, {
      type: "personal",
      name: `Wrap Race ${testRunId}`,
      slug: `wrap-race-${testRunId}`,
      traits: [BotTraits.ACTIVE_SCRATCHPAD],
    })
    const apiKey = await createBotKey(client, workspace.id, bot.id, [WORKSPACE_PERMISSION_SCOPES.BOT_RUNTIME_WRITE])

    const ownerPublicKey = await publicKeyBase64()
    const setKey = await client.post<{ key: { keyId: string } }>(`/api/workspaces/${workspace.id}/users/me/e2e-key`, {
      publicKey: ownerPublicKey,
      slots: [
        {
          kind: "passphrase",
          wrappedPrivate: bytesToBase64(new TextEncoder().encode("test-bundle")),
          kdfSalt: bytesToBase64(crypto.getRandomValues(new Uint8Array(16))),
          kdfParams: { algorithm: "argon2id", m: 65536, t: 3, p: 1, version: 19 },
        },
        {
          kind: "recovery",
          wrappedPrivate: bytesToBase64(new TextEncoder().encode("test-recovery")),
          kdfSalt: bytesToBase64(crypto.getRandomValues(new Uint8Array(16))),
        },
      ],
    })
    const ownerKeyId = setKey.data.key.keyId

    const bikPublicKey = await publicKeyBase64()
    const bikKeyId = `bik_${testRunId}`
    const instanceId = `wrap-race-inst-${testRunId}`
    const runtimeSessionId = `wrap-race-sess-${testRunId}`
    await botApiPost(client, workspace.id, "/bot-runtime/presence", apiKey, {
      runtimeKind: "claude-code-channel",
      instanceId,
      runtimeSessionId,
      status: "available",
      acceptingInvocations: true,
      publicKey: bikPublicKey,
      publicKeyId: bikKeyId,
    })
    const session = await botApiPost<{ data: { rootStreamId: string } }>(
      client,
      workspace.id,
      "/bot-runtime/sessions",
      apiKey,
      {
        runtimeKind: "claude-code-channel",
        instanceId,
        runtimeSessionId,
        displayName: "Wrap race",
        localCwd: "/tmp/threa-wrap-race",
        e2e: { ownerKeyId },
      }
    )
    const rootStreamId = session.data.data.rootStreamId

    const recipients = [
      { recipientKind: "user" as const, recipientKeyId: ownerKeyId, publicKeyBase64: ownerPublicKey },
      { recipientKind: "bot" as const, recipientKeyId: bikKeyId, publicKeyBase64: bikPublicKey },
    ]
    const first = await mintStreamKeyWraps({ streamId: rootStreamId, keyGeneration: 0, recipients })
    const second = await mintStreamKeyWraps({ streamId: rootStreamId, keyGeneration: 0, recipients })

    let arrived = 0
    let releaseBarrier: () => void = () => {}
    const barrier = new Promise<void>((resolve) => {
      releaseBarrier = resolve
    })
    const listForStream = StreamE2eKeyWrapsRepository.listForStream.bind(StreamE2eKeyWrapsRepository)
    spyOn(StreamE2eKeyWrapsRepository, "listForStream").mockImplementation(async (db, workspaceId, streamId) => {
      if (streamId === rootStreamId && arrived < 2) {
        arrived++
        if (arrived === 2) releaseBarrier()
        await Promise.race([barrier, new Promise((resolve) => setTimeout(resolve, 500))])
      }
      return listForStream(db, workspaceId, streamId)
    })

    const provision = (wraps: typeof first.wraps) =>
      botApiPost(client, workspace.id, `/streams/${rootStreamId}/e2e/key-wraps`, apiKey, { keyGeneration: 0, wraps })
    const responses = await Promise.all([provision(first.wraps), provision(second.wraps)])
    mock.restore()

    const pool = createTestServerPool()
    const stored = await StreamE2eKeyWrapsRepository.listForStream(pool, workspace.id, rootStreamId)
    await pool.end()
    const winner = responses[0]!.status === 200 ? first : second
    expect({
      statuses: responses.map((r) => r.status).toSorted(),
      stored: stored.map((w) => w.wrapCt).toSorted(),
    }).toEqual({
      statuses: [200, 409],
      stored: winner.wraps.map((w) => w.wrapCt).toSorted(),
    })
  })
})
