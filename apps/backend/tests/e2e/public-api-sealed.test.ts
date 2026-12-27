import { describe, expect, setDefaultTimeout, test } from "bun:test"
import { BotTraits, E2E_PLACEHOLDER_CONTENT_MARKDOWN, WORKSPACE_PERMISSION_SCOPES } from "@threahq/types"
import {
  botApiGet,
  createBot,
  createBotKey,
  createUserKey,
  createWorkspace,
  getBaseUrl,
  loginAs,
  TestClient,
} from "../client"
import {
  base64ToBytes,
  buildMessageAad,
  buildWrapAad,
  bytesToBase64,
  exportPublicKey,
  generateKeyPair,
  openMessageAsString,
  parseSealedPayload,
  sealMessage,
  serializeSealedPayload,
  STREAM_ENVELOPE_VERSION,
  unwrapStreamKey,
  type StreamEnvelope,
} from "../../../../extensions/bot-runtime-client/src/crypto"
import { mintStreamKeyWraps, type BotIdentityKey } from "../../../../extensions/bot-runtime-client/src/sealed"
import { createTestServerPool } from "../integration/setup"
import { SealedStreamClient } from "../../../../extensions/bot-runtime-client/src/sealed-stream-client"

setDefaultTimeout(120_000)

const testRunId = Math.random().toString(36).substring(7)

interface WireWraps {
  currentKeyGeneration: number
  ownerUserId: string
  wraps: Array<{
    keyGeneration: number
    recipientKeyId: string
    recipientKind: string
    wrapEnc: string
    wrapCt: string
  }>
}

interface WireMessage {
  id: string
  content: string
  sealed?: { ciphertext: string; envelope: StreamEnvelope }
}

interface OwnerWireEvent {
  eventType: string
  payload: {
    messageId?: string
    contentMarkdown?: string
    ciphertext?: string
    envelope?: StreamEnvelope
  }
}

async function setupSealedScratchpad(label: string) {
  const runId = `${label}-${testRunId}`
  const client = new TestClient()
  await loginAs(client, `pub-${runId}@test.com`, "Sealed Reader")
  const workspace = await createWorkspace(client, `Sealed WS ${runId}`)
  const bootstrap = await client.get<{ data: { users: Array<{ id: string }> } }>(
    `/api/workspaces/${workspace.id}/bootstrap`
  )
  const ownerUserId = bootstrap.data.data.users[0].id
  const bot = await createBot(client, workspace.id, {
    type: "personal",
    name: `Sealed Bot ${runId}`,
    slug: `${runId}`,
    traits: [BotTraits.ACTIVE_SCRATCHPAD, BotTraits.MENTIONABLE],
  })
  const runtimeKey = await createBotKey(client, workspace.id, bot.id, [
    WORKSPACE_PERMISSION_SCOPES.BOT_RUNTIME_WRITE,
    WORKSPACE_PERMISSION_SCOPES.BOT_INVOCATIONS_WRITE,
  ])
  const ownerKeyPair = await generateKeyPair()
  const ownerPublicKeyB64 = bytesToBase64(await exportPublicKey(ownerKeyPair.publicKey))
  const setKey = await client.post<{ key: { keyId: string } }>(`/api/workspaces/${workspace.id}/users/me/e2e-key`, {
    publicKey: ownerPublicKeyB64,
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
  expect(setKey.status).toBe(201)
  const ownerKeyId = setKey.data.key.keyId

  const pair = await generateKeyPair()
  const bik: BotIdentityKey = {
    publicKeyId: `bik_${runId}`,
    publicKeyBase64: bytesToBase64(await exportPublicKey(pair.publicKey)),
    privateKey: pair.privateKey,
  }
  const instanceId = `inst-${runId}`
  const runtimeSessionId = `sess-${runId}`
  await client.request(
    "POST",
    `/api/v1/workspaces/${workspace.id}/bot-runtime/presence`,
    {
      runtimeKind: "claude-code-channel",
      instanceId,
      runtimeSessionId,
      status: "available",
      acceptingInvocations: true,
      publicKey: bik.publicKeyBase64,
      publicKeyId: bik.publicKeyId,
    },
    { Authorization: `Bearer ${runtimeKey}` }
  )

  const session = await client.request<{ data: { rootStreamId: string; e2eEnabled?: boolean } }>(
    "POST",
    `/api/v1/workspaces/${workspace.id}/bot-runtime/sessions`,
    {
      runtimeKind: "claude-code-channel",
      instanceId,
      runtimeSessionId,
      displayName: `Sealed ${runId}`,
      localCwd: "/tmp/threa-sealed",
      e2e: { ownerKeyId },
    },
    { Authorization: `Bearer ${runtimeKey}` }
  )
  expect(session.status).toBe(200)
  expect(session.data.data.e2eEnabled).toBe(true)
  const rootStreamId = session.data.data.rootStreamId

  const minted = await mintStreamKeyWraps({
    streamId: rootStreamId,
    keyGeneration: 0,
    recipients: [
      { recipientKind: "user", recipientKeyId: ownerKeyId, publicKeyBase64: ownerPublicKeyB64 },
      { recipientKind: "bot", recipientKeyId: bik.publicKeyId, publicKeyBase64: bik.publicKeyBase64 },
    ],
  })
  const provision = await client.request(
    "POST",
    `/api/v1/workspaces/${workspace.id}/streams/${rootStreamId}/e2e/key-wraps`,
    { keyGeneration: 0, wraps: minted.wraps },
    { Authorization: `Bearer ${runtimeKey}` }
  )
  expect(provision.status).toBe(200)

  return {
    client,
    workspace,
    ownerUserId,
    bot,
    runtimeKey,
    ownerKeyId,
    ownerKeyPair,
    ownerPublicKeyB64,
    bik,
    rootStreamId,
  }
}

describe("public API sealed reads", () => {
  test("a streams:read key recovers the stream key and opens the sealed bodies it lists", async () => {
    const { client, workspace, ownerUserId, bot, ownerKeyPair, ownerKeyId, bik, rootStreamId } =
      await setupSealedScratchpad("read")
    const readKey = await createBotKey(
      client,
      workspace.id,
      bot.id,
      [WORKSPACE_PERMISSION_SCOPES.STREAMS_READ, WORKSPACE_PERMISSION_SCOPES.MESSAGES_READ],
      "sealed-reader"
    )

    const ownerWrapsRes = await client.get<{ wraps: Array<Record<string, string | number>> }>(
      `/api/workspaces/${workspace.id}/streams/${rootStreamId}/e2e/key-wraps`
    )
    const ownerWrap = ownerWrapsRes.data.wraps.find((w) => w.recipientKeyId === ownerKeyId)!
    const ownerSsk = await unwrapStreamKey({
      enc: base64ToBytes(String(ownerWrap.wrapEnc)),
      ct: base64ToBytes(String(ownerWrap.wrapCt)),
      recipientPrivateKey: ownerKeyPair.privateKey,
      aad: buildWrapAad({ streamId: rootStreamId, keyGeneration: 0, recipientKeyId: ownerKeyId }),
    })
    const secret = `sealed-public-read-${testRunId}`
    const messageId = `msg_pubread_${testRunId}`
    const sealedBody = await sealMessage({
      key: ownerSsk,
      keyGeneration: 0,
      payload: serializeSealedPayload(secret),
      aad: buildMessageAad({ streamId: rootStreamId, messageId, senderId: ownerUserId }),
    })
    const sent = await client.post<{ message: { id: string } }>(`/api/workspaces/${workspace.id}/messages`, {
      streamId: rootStreamId,
      ciphertext: bytesToBase64(sealedBody.ciphertext),
      envelope: sealedBody.envelope,
      e2eVersion: 2,
    })
    expect(sent.status).toBe(201)
    const sentMessageId = sent.data.message.id

    const fanout = await client.post<{ message: { id: string } }>(`/api/workspaces/${workspace.id}/messages`, {
      streamId: rootStreamId,
      ciphertext: bytesToBase64(sealedBody.ciphertext),
      envelope: {
        v: 1,
        ciphertext: bytesToBase64(sealedBody.ciphertext),
        iv: sealedBody.envelope.iv,
        aad: sealedBody.envelope.aad,
        recipients: [{ recipientKeyId: ownerKeyId, enc: "ZW5j", ct: "Y3Q" }],
      },
      e2eVersion: 1,
    })
    expect(fanout.status).toBe(201)
    const fanoutMessageId = fanout.data.message.id

    const wrapsRes = await botApiGet<{ data: WireWraps }>(
      client,
      workspace.id,
      `/streams/${rootStreamId}/e2e/key-wraps`,
      readKey
    )
    expect(wrapsRes).toMatchObject({ status: 200, data: { data: { currentKeyGeneration: 0, ownerUserId } } })
    const botWrap = wrapsRes.data.data.wraps.find((w) => w.recipientKeyId === bik.publicKeyId)
    expect(botWrap).toMatchObject({ keyGeneration: 0, recipientKind: "bot" })

    const ssk = await unwrapStreamKey({
      enc: base64ToBytes(botWrap!.wrapEnc),
      ct: base64ToBytes(botWrap!.wrapCt),
      recipientPrivateKey: bik.privateKey,
      aad: buildWrapAad({ streamId: rootStreamId, keyGeneration: 0, recipientKeyId: bik.publicKeyId }),
    })

    const listed = await botApiGet<{ data: WireMessage[] }>(
      client,
      workspace.id,
      `/streams/${rootStreamId}/messages`,
      readKey
    )
    expect(listed.status).toBe(200)
    const row = listed.data.data.find((m) => m.id === sentMessageId)
    expect(row).toBeDefined()
    expect(row!.content).toBe(E2E_PLACEHOLDER_CONTENT_MARKDOWN)
    expect(row!.sealed?.envelope).toMatchObject({ v: STREAM_ENVELOPE_VERSION, keyGeneration: 0 })

    const fanoutRow = listed.data.data.find((m) => m.id === fanoutMessageId)
    expect(fanoutRow).toBeDefined()
    expect(fanoutRow!.content).toBe(E2E_PLACEHOLDER_CONTENT_MARKDOWN)
    expect(fanoutRow!.sealed).toBeUndefined()

    const opened = await openMessageAsString({
      key: ssk,
      ciphertext: base64ToBytes(row!.sealed!.ciphertext),
      envelope: row!.sealed!.envelope,
    })
    expect(parseSealedPayload(opened).contentMarkdown).toBe(secret)
  })
})

describe("public API sealed sends", () => {
  test("a messages:write key seals a body into the stream and reads it straight back", async () => {
    const { client, workspace, bot, bik, rootStreamId } = await setupSealedScratchpad("send")
    const writeKey = await createBotKey(
      client,
      workspace.id,
      bot.id,
      [
        WORKSPACE_PERMISSION_SCOPES.MESSAGES_WRITE,
        WORKSPACE_PERMISSION_SCOPES.STREAMS_READ,
        WORKSPACE_PERMISSION_SCOPES.MESSAGES_READ,
      ],
      "sealed-writer"
    )

    const wrapsRes = await botApiGet<{ data: WireWraps }>(
      client,
      workspace.id,
      `/streams/${rootStreamId}/e2e/key-wraps`,
      writeKey
    )
    expect(wrapsRes.status).toBe(200)
    const botWrap = wrapsRes.data.data.wraps.find((w) => w.recipientKeyId === bik.publicKeyId)!
    const ssk = await unwrapStreamKey({
      enc: base64ToBytes(botWrap.wrapEnc),
      ct: base64ToBytes(botWrap.wrapCt),
      recipientPrivateKey: bik.privateKey,
      aad: buildWrapAad({ streamId: rootStreamId, keyGeneration: 0, recipientKeyId: bik.publicKeyId }),
    })

    const secret = `sealed-public-send-${testRunId}`
    const sealedBody = await sealMessage({
      key: ssk,
      keyGeneration: wrapsRes.data.data.currentKeyGeneration,
      payload: serializeSealedPayload(secret),
      aad: buildMessageAad({ streamId: rootStreamId, messageId: `msg_pubsend_${testRunId}`, senderId: bot.id }),
    })

    const sent = await client.request<{ data: WireMessage }>(
      "POST",
      `/api/v1/workspaces/${workspace.id}/streams/${rootStreamId}/messages`,
      { sealed: { ciphertext: bytesToBase64(sealedBody.ciphertext), envelope: sealedBody.envelope } },
      { Authorization: `Bearer ${writeKey}` }
    )
    expect(sent.status).toBe(201)
    expect(sent.data.data.content).toBe(E2E_PLACEHOLDER_CONTENT_MARKDOWN)
    expect(sent.data.data.sealed?.envelope).toMatchObject({ v: STREAM_ENVELOPE_VERSION, keyGeneration: 0 })

    const listed = await botApiGet<{ data: WireMessage[] }>(
      client,
      workspace.id,
      `/streams/${rootStreamId}/messages`,
      writeKey
    )
    const row = listed.data.data.find((m) => m.id === sent.data.data.id)
    expect(row).toBeDefined()
    const opened = await openMessageAsString({
      key: ssk,
      ciphertext: base64ToBytes(row!.sealed!.ciphertext),
      envelope: row!.sealed!.envelope,
    })
    expect(parseSealedPayload(opened).contentMarkdown).toBe(secret)
  })

  test("a sealed stream refuses a plaintext body", async () => {
    const { client, workspace, bot, rootStreamId } = await setupSealedScratchpad("plainrej")
    const writeKey = await createBotKey(
      client,
      workspace.id,
      bot.id,
      [WORKSPACE_PERMISSION_SCOPES.MESSAGES_WRITE],
      "plain-writer"
    )

    const res = await client.request<{ code: string }>(
      "POST",
      `/api/v1/workspaces/${workspace.id}/streams/${rootStreamId}/messages`,
      { content: "this would land in the clear" },
      { Authorization: `Bearer ${writeKey}` }
    )
    expect(res.status).toBe(400)
    expect(res.data.code).toBe("E2E_STREAM_REQUIRES_CIPHERTEXT")
  })
})

describe("SealedStreamClient over the public API", () => {
  test("opens what the owner sealed and seals a reply the owner opens", async () => {
    const { client, workspace, ownerUserId, bot, ownerKeyPair, ownerKeyId, bik, rootStreamId } =
      await setupSealedScratchpad("sdk")
    const apiKey = await createBotKey(
      client,
      workspace.id,
      bot.id,
      [
        WORKSPACE_PERMISSION_SCOPES.STREAMS_READ,
        WORKSPACE_PERMISSION_SCOPES.MESSAGES_READ,
        WORKSPACE_PERMISSION_SCOPES.MESSAGES_WRITE,
      ],
      "sdk-client"
    )

    const ownerWrapsRes = await client.get<{ wraps: Array<Record<string, string | number>> }>(
      `/api/workspaces/${workspace.id}/streams/${rootStreamId}/e2e/key-wraps`
    )
    const ownerWrap = ownerWrapsRes.data.wraps.find((w) => w.recipientKeyId === ownerKeyId)!
    const ownerSsk = await unwrapStreamKey({
      enc: base64ToBytes(String(ownerWrap.wrapEnc)),
      ct: base64ToBytes(String(ownerWrap.wrapCt)),
      recipientPrivateKey: ownerKeyPair.privateKey,
      aad: buildWrapAad({ streamId: rootStreamId, keyGeneration: 0, recipientKeyId: ownerKeyId }),
    })
    const fromOwner = `sdk-owner-${testRunId}`
    const ownerMessageId = `msg_sdkowner_${testRunId}`
    const ownerSealed = await sealMessage({
      key: ownerSsk,
      keyGeneration: 0,
      payload: serializeSealedPayload(fromOwner),
      aad: buildMessageAad({ streamId: rootStreamId, messageId: ownerMessageId, senderId: ownerUserId }),
    })
    const ownerSend = await client.post<{ message: { id: string } }>(`/api/workspaces/${workspace.id}/messages`, {
      streamId: rootStreamId,
      ciphertext: bytesToBase64(ownerSealed.ciphertext),
      envelope: ownerSealed.envelope,
      e2eVersion: 2,
      clientMessageId: ownerMessageId,
    })
    expect(ownerSend.status).toBe(201)

    const sealedClient = new SealedStreamClient({
      baseUrl: getBaseUrl(),
      apiKey,
      workspaceId: workspace.id,
      keys: { keysForStream: async () => [{ keyId: bik.publicKeyId, privateKey: bik.privateKey }] },
    })

    const page = await sealedClient.readMessages(rootStreamId)
    const read = page.messages.find((m) => m.id === ownerSend.data.message.id)
    expect(read).toMatchObject({ contentMarkdown: fromOwner, authorType: "user", authorId: ownerUserId })

    const fromBot = `sdk-bot-${testRunId}`
    const reply = await sealedClient.sendMessage(rootStreamId, fromBot)

    const ownerView = await client.get<{ events: OwnerWireEvent[] }>(
      `/api/workspaces/${workspace.id}/streams/${rootStreamId}/events`
    )
    const event = ownerView.data.events.find(
      (candidate) => candidate.eventType === "message_created" && candidate.payload.messageId === reply.messageId
    )
    expect(event).toBeDefined()
    expect(event!.payload.contentMarkdown).toBe(E2E_PLACEHOLDER_CONTENT_MARKDOWN)
    expect(JSON.stringify(ownerView.data.events)).not.toContain(fromBot)
    const opened = await openMessageAsString({
      key: ownerSsk,
      ciphertext: base64ToBytes(event!.payload.ciphertext!),
      envelope: event!.payload.envelope!,
    })
    expect(parseSealedPayload(opened).contentMarkdown).toBe(fromBot)
    expect(base64ToBytes(event!.payload.envelope!.aad)).toEqual(
      buildMessageAad({ streamId: rootStreamId, messageId: reply.clientMessageId, senderId: bot.id })
    )
  })
})

describe("public API my encryption key", () => {
  test("hands a user key its own sealed bundle and refuses a bot key", async () => {
    const runId = `mykey-${testRunId}`
    const client = new TestClient()
    const workosUser = await loginAs(client, `${runId}@test.com`, "Key Owner")
    const workspace = await createWorkspace(client, `MyKey WS ${runId}`)

    const pool = createTestServerPool()
    try {
      await pool.query(
        `INSERT INTO workspace_user_permissions (workspace_id, workos_user_id, role_slugs, status, last_event_at)
         VALUES ($1, $2, '{owner}', 'active', now()) ON CONFLICT DO NOTHING`,
        [workspace.id, workosUser.id]
      )
    } finally {
      await pool.end()
    }

    const { value: userKey } = await createUserKey(client, workspace.id, {
      name: runId,
      scopes: [WORKSPACE_PERMISSION_SCOPES.MESSAGES_READ],
    })

    const missing = await botApiGet<{ code?: string }>(client, workspace.id, "/me/e2e-key", userKey)
    expect(missing.status).toBe(404)
    expect(missing.data.code).toBe("E2E_KEY_NOT_FOUND")

    const bundle = bytesToBase64(crypto.getRandomValues(new Uint8Array(45)))
    const salt = bytesToBase64(crypto.getRandomValues(new Uint8Array(16)))
    const pair = await generateKeyPair()
    const publicKey = bytesToBase64(await exportPublicKey(pair.publicKey))
    const kdfParams = { algorithm: "argon2id", m: 65536, t: 3, p: 1, version: 19 }
    const setKey = await client.post<{ key: { keyId: string } }>(`/api/workspaces/${workspace.id}/users/me/e2e-key`, {
      publicKey,
      slots: [
        { kind: "passphrase", wrappedPrivate: bundle, kdfSalt: salt, kdfParams },
        { kind: "recovery", wrappedPrivate: bundle, kdfSalt: salt },
      ],
    })
    expect(setKey.status).toBe(201)

    const mine = await botApiGet<{ data: Record<string, unknown> }>(client, workspace.id, "/me/e2e-key", userKey)
    expect(mine.status).toBe(200)
    expect(mine.data.data).toMatchObject({
      keyId: setKey.data.key.keyId,
      publicKey,
      encryptedPrivateBundle: bundle,
      kdfSalt: salt,
      kdfParams,
    })

    const bot = await createBot(client, workspace.id, {
      type: "personal",
      name: `MyKey Bot ${runId}`,
      slug: runId,
      traits: [BotTraits.MENTIONABLE],
    })
    const botKey = await createBotKey(
      client,
      workspace.id,
      bot.id,
      [WORKSPACE_PERMISSION_SCOPES.MESSAGES_READ],
      "mykey-bot"
    )
    const refused = await botApiGet(client, workspace.id, "/me/e2e-key", botKey)
    expect(refused.status).toBe(403)
  })
})
