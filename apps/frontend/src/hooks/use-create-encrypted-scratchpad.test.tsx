import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { act, renderHook } from "@testing-library/react"
import { createElement, type ReactNode } from "react"
import { toast } from "sonner"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { bytesToBase64 } from "@threahq/crypto"
import { BotTraits, type SetScratchpadAgentResponse, type Stream } from "@threahq/types"
import { e2eActorsApi } from "@/api/e2e-actors"
import { e2eKeyWrapsApi } from "@/api/e2e-key-wraps"
import { ServicesProvider, type StreamService } from "@/contexts"
import { db, type CachedBot } from "@/db"
import { generateUIK, type UserIdentityKey } from "@/lib/crypto/keys"
import { clearStreamKeyCache } from "@/lib/crypto/stream-key-cache"
import * as e2eSession from "@/stores/e2e-session-store"
import { SyncEngineContext } from "@/sync/sync-engine"
import { makeCachedStream } from "@/test/workspace-rows"
import { useCreateEncryptedScratchpad } from "./use-create-encrypted-scratchpad"

const WS = "ws_1"
const ME = "member_1"
const STREAM = "stream_enc"
const OWNER_KEY_ID = "e2ek_owner"

const PI_BOX: CachedBot = {
  id: "bot_mine",
  workspaceId: WS,
  type: "personal",
  ownerUserId: ME,
  traits: [BotTraits.ACTIVE_SCRATCHPAD],
  slug: "pi-box",
  name: "Pi Box",
  description: null,
  avatarEmoji: null,
  avatarUrl: null,
  archivedAt: null,
  createdAt: "2026-03-01T10:00:00Z",
  updatedAt: "2026-03-01T10:00:00Z",
  _cachedAt: 1,
}

function encryptedStream(overrides: Partial<Stream> = {}): Stream {
  return {
    ...makeCachedStream(WS, STREAM, {
      type: "scratchpad",
      companionMode: "on",
      createdBy: ME,
      e2eEnabled: true,
      agentBotId: null,
    }),
    ...overrides,
  } as unknown as Stream
}

async function seedDefaultAgent(defaultAgentBotId: string | null) {
  await db.userPreferences.put({
    id: WS,
    workspaceId: WS,
    userId: ME,
    theme: "system",
    sendMode: "enter",
    defaultAgentBotId,
    defaultAgentModel: null,
    lastAgentBotId: null,
    _cachedAt: 1,
  })
}

let ownerKey: UserIdentityKey
let botKey: UserIdentityKey
let calls: string[]

function renderCreate() {
  const streams = {
    create: vi.fn(async () => {
      calls.push("create")
      return encryptedStream()
    }),
    setAgent: vi.fn(async (): Promise<SetScratchpadAgentResponse> => {
      calls.push("setAgent")
      return {
        stream: encryptedStream({
          agentBotId: "bot_mine",
          companionMode: "off",
          e2eActors: [{ kind: "bot", actorId: "bot_mine" }],
        }),
        keyRoll: {
          nextGeneration: 1,
          recipients: [{ recipientKeyId: "rek_bot", recipientKind: "bot", publicKey: bytesToBase64(botKey.publicKey) }],
        },
      }
    }),
  }
  const queryClient = new QueryClient()
  function Wrapper({ children }: { children: ReactNode }) {
    return createElement(
      SyncEngineContext.Provider,
      { value: { subscribeStream: vi.fn(async () => undefined) } as never },
      createElement(
        QueryClientProvider,
        { client: queryClient },
        createElement(ServicesProvider, { services: { streams: streams as unknown as StreamService }, children })
      )
    )
  }
  const { result } = renderHook(() => useCreateEncryptedScratchpad(WS, ME), { wrapper: Wrapper })
  const create = async (withAriadne: boolean) => {
    let id = ""
    await act(async () => {
      id = await result.current(withAriadne)
    })
    return id
  }
  return { streams, create }
}

describe("useCreateEncryptedScratchpad", () => {
  beforeEach(async () => {
    clearStreamKeyCache()
    calls = []
    ownerKey = await generateUIK()
    botKey = await generateUIK()
    await Promise.all([db.userPreferences.clear(), db.bots.clear(), db.streams.clear()])
    await db.bots.put(PI_BOX)
    vi.spyOn(e2eSession, "getE2eSessionState").mockReturnValue({
      status: "unlocked",
      keyId: OWNER_KEY_ID,
      publicKey: ownerKey.publicKey,
      privateKey: ownerKey.privateKey,
      deviceTrusted: true,
      error: null,
    })
    vi.spyOn(e2eKeyWrapsApi, "store").mockImplementation(async () => {
      calls.push("storeOwnerWrap")
    })
    vi.spyOn(e2eKeyWrapsApi, "roll").mockImplementation(async (_ws, _id, input) => {
      calls.push(`roll:${input.wraps.map((w) => w.recipientKeyId).join(",")}`)
    })
    vi.spyOn(e2eActorsApi, "invite").mockImplementation(async () => {
      calls.push("inviteEnclave")
      return { stream: encryptedStream({ e2eActors: [{ kind: "enclave", actorId: "enclave" }] }), keyRoll: null }
    })
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it("should set the seeded bot after the owner's first wrap is stored, and resolve only once the key is wrapped to it", async () => {
    await seedDefaultAgent("bot_mine")
    const { streams, create } = renderCreate()

    const id = await create(true)

    expect({
      id,
      calls,
      setAgent: streams.setAgent.mock.calls,
      agentBotId: (await db.streams.get([WS, STREAM]))?.agentBotId,
    }).toEqual({
      id: STREAM,
      calls: ["create", "storeOwnerWrap", "setAgent", `roll:${OWNER_KEY_ID},rek_bot`],
      setAgent: [[WS, STREAM, { botId: "bot_mine", model: undefined }]],
      agentBotId: "bot_mine",
    })
  })

  it("should invite the enclave as before when no bot is seeded", async () => {
    await seedDefaultAgent(null)
    const { create } = renderCreate()

    await create(true)

    expect(calls).toEqual(["create", "storeOwnerWrap", "inviteEnclave"])
  })

  it("should seed nothing on an encrypted quick note", async () => {
    await seedDefaultAgent("bot_mine")
    const { create } = renderCreate()

    await create(false)

    expect(calls).toEqual(["create", "storeOwnerWrap"])
  })

  it("should keep the new scratchpad and its key, quiet and with no agent, when setting the seeded bot fails", async () => {
    await seedDefaultAgent("bot_mine")
    const error = vi.spyOn(toast, "error").mockReturnValue("e1")
    const { streams, create } = renderCreate()
    streams.setAgent.mockRejectedValueOnce(new Error("Agent refused"))

    const id = await create(true)

    const stored = await db.streams.get([WS, STREAM])
    expect({
      id,
      calls,
      created: streams.create.mock.calls,
      errors: error.mock.calls,
      stored: { id: stored?.id, agentBotId: stored?.agentBotId },
    }).toEqual({
      id: STREAM,
      calls: ["create", "storeOwnerWrap"],
      created: [[WS, { type: "scratchpad", e2eEnabled: true, e2eOwnerKeyId: OWNER_KEY_ID, companionMode: "off" }]],
      errors: [["Agent refused"]],
      stored: { id: STREAM, agentBotId: null },
    })
  })
})
