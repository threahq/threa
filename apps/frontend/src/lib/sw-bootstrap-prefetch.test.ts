import { afterEach, describe, expect, it, vi } from "vitest"
import { ACCOUNT_ASSERTION_HEADER, sharedMessageSlotKey, type StreamEvent } from "@threahq/types"
import { ThreaDatabase, accountDbName, db } from "@/db"
import { respondToBootstrapRequest, runBootstrapSync } from "./sw-bootstrap-prefetch"

const missingSlot = (messageId: string) => ({ type: "sharedMessage", state: "missing", messageId }) as const

// The SW has no AccountScope, so the prefetch must open the per-account
// database (accountDbName) explicitly — writing through the default `db` proxy
// lands in the pre-auth "threa" database the signed-in app never reads. These
// tests are the regression guard for that account routing.

function makeEvent(overrides: Partial<StreamEvent> & { id: string; streamId: string; sequence: string }): StreamEvent {
  return {
    eventType: "message_created",
    payload: { messageId: overrides.id, contentMarkdown: "hello" },
    actorId: "user_1",
    actorType: "user",
    createdAt: new Date().toISOString(),
    ...overrides,
  } as StreamEvent
}

function jsonResponse(data: unknown): Response {
  return new Response(JSON.stringify({ data }), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  })
}

/**
 * Mock fetch per-path. The workspace bootstrap URL answers 404 so
 * prefetchWorkspaceBootstrap returns before touching the Cache API (jsdom has
 * no CacheStorage); its cache-write path is unchanged by this refactor.
 */
function mockFetch(routes: Record<string, unknown>, authAs?: string | null): ReturnType<typeof vi.fn> {
  const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input)
    // The worker fetches with the browser's active session cookie, so every
    // prefetch first asks who that is. Tests declare it explicitly.
    if (url.includes("/api/auth/me")) {
      return authAs
        ? new Response(JSON.stringify({ id: authAs }), { status: 200, headers: { "Content-Type": "application/json" } })
        : new Response(null, { status: 401 })
    }
    for (const [fragment, data] of Object.entries(routes)) {
      if (url.includes(fragment)) return jsonResponse(data)
    }
    return new Response(null, { status: 404 })
  })
  vi.stubGlobal("fetch", fetchMock)
  return fetchMock
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe("runBootstrapSync account routing", () => {
  it("writes stream bootstrap events into the account's database, not the default one", async () => {
    const workosUserId = "user_acct_route"
    const streamId = "stream_route1"
    mockFetch(
      {
        [`/streams/${streamId}/bootstrap`]: {
          stream: { id: streamId, workspaceId: "ws_1", type: "channel", slug: "general" },
          events: [
            makeEvent({ id: "evt_1", streamId, sequence: "1" }),
            makeEvent({ id: "evt_2", streamId, sequence: "2" }),
          ],
        },
      },
      workosUserId
    )

    await runBootstrapSync({ workspaceId: "ws_1", streamId, messageId: null, workosUserId })

    const accountDb = new ThreaDatabase(accountDbName(workosUserId))
    const accountEvents = await accountDb.events.where("[workspaceId+streamId]").equals(["ws_1", streamId]).toArray()
    expect(accountEvents.map((e) => e.id).sort()).toEqual(["evt_1", "evt_2"])
    expect(accountEvents[0].workspaceId).toBe("ws_1")
    expect(accountEvents[0]._sequenceNum).toBe(1)

    // The default (pre-auth) database the signed-in app never reads must stay
    // untouched — writing there is exactly the bug this guards against.
    const defaultEvents = await db.events.where("[workspaceId+streamId]").equals(["ws_1", streamId]).toArray()
    expect(defaultEvents).toEqual([])
  })

  it("prefetches nothing when the browser is signed in as a different account", async () => {
    // The worker fetches with whatever session cookie the browser holds. If the
    // viewer has since switched, that response is the *active* account's view of
    // the workspace — writing it into the push recipient's database would hand
    // one account the other's messages.
    const workosUserId = "user_push_recipient"
    const streamId = "stream_wrong_cred"
    const fetchMock = mockFetch(
      {
        [`/streams/${streamId}/bootstrap`]: {
          stream: { id: streamId, workspaceId: "ws_1", type: "channel", slug: "general" },
          events: [makeEvent({ id: "evt_leak", streamId, sequence: "1" })],
        },
      },
      "user_currently_active"
    )

    await runBootstrapSync({ workspaceId: "ws_1", streamId, messageId: null, workosUserId })

    const accountDb = new ThreaDatabase(accountDbName(workosUserId))
    expect(await accountDb.events.where("[workspaceId+streamId]").equals(["ws_1", streamId]).toArray()).toEqual([])
    // Only the identity probe ran; no workspace or stream data was fetched.
    expect(fetchMock.mock.calls.map((c) => String(c[0]))).toEqual(["/api/auth/me"])
  })

  it("should send the recipient's account assertion header on every prefetch request", async () => {
    const workosUserId = "user_asserted"
    const fetchMock = mockFetch({}, workosUserId)

    await runBootstrapSync({ workspaceId: "ws_1", streamId: "stream_1", messageId: "msg_1", workosUserId })

    const prefetches = fetchMock.mock.calls
      .filter(([input]) => !String(input).includes("/api/auth/me"))
      .map(([input, init]) => ({
        path: String(input).split("?")[0],
        asserted: new Headers((init as RequestInit | undefined)?.headers).get(ACCOUNT_ASSERTION_HEADER),
      }))
    expect(prefetches).toEqual([
      { path: "/api/workspaces/ws_1/streams/stream_1/bootstrap", asserted: workosUserId },
      { path: "/api/workspaces/ws_1/streams/stream_1/events/around", asserted: workosUserId },
      { path: "/api/workspaces/ws_1/bootstrap", asserted: workosUserId },
    ])
  })

  it("persists the bootstrap's canonical slot carrier into the account database", async () => {
    const workosUserId = "user_acct_slots"
    const streamId = "stream_slots1"
    mockFetch(
      {
        [`/streams/${streamId}/bootstrap`]: {
          stream: { id: streamId, workspaceId: "ws_1", type: "channel", slug: "general" },
          events: [makeEvent({ id: "evt_s1", streamId, sequence: "1" })],
          slots: { [sharedMessageSlotKey("msg_src")]: missingSlot("msg_src") },
        },
      },
      workosUserId
    )

    await runBootstrapSync({ workspaceId: "ws_1", streamId, messageId: null, workosUserId })

    const accountDb = new ThreaDatabase(accountDbName(workosUserId))
    const rows = await accountDb.slots.where("[workspaceId+streamId]").equals(["ws_1", streamId]).toArray()
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ slotKey: sharedMessageSlotKey("msg_src"), value: missingSlot("msg_src") })
  })
})

describe("respondToBootstrapRequest", () => {
  const PATH = "https://app.threa.io/api/workspaces/ws_1/bootstrap"
  const keyFor = (workosUserId: string) => `${PATH}?account=${workosUserId}`
  const requestAs = (workosUserId: string, init?: RequestInit & { extraParams?: string }) =>
    new Request(`${PATH}?account=${workosUserId}${init?.extraParams ?? ""}`, init)

  /** Minimal Cache stand-in — jsdom has no CacheStorage. */
  function fakeCache(seed?: Record<string, Response>) {
    const store = new Map<string, Response>(Object.entries(seed ?? {}))
    return {
      store,
      match: vi.fn(async (key: string) => store.get(key)),
      delete: vi.fn(async (key: string) => store.delete(key)),
    } as unknown as Cache & { store: Map<string, Response> }
  }

  it("serves the pre-fetched copy once, then drops it", async () => {
    const cache = fakeCache({ [keyFor("user_a")]: new Response("cached") })
    const fetchImpl = vi.fn(async () => new Response("network"))

    const res = await respondToBootstrapRequest(requestAs("user_a"), cache, fetchImpl)

    expect(await res.text()).toBe("cached")
    expect(fetchImpl).not.toHaveBeenCalled()
    expect(cache.delete).toHaveBeenCalledWith(keyFor("user_a"))
  })

  it("never answers one account from another account's pre-fetched snapshot", async () => {
    // A workspace snapshot is viewer-specific — stream membership, read state,
    // DM names. Two accounts on this browser can both be members of the same
    // workspace, so a URL-only key handed the second one the first one's view
    // of it, private scratchpads included.
    const cache = fakeCache({
      [keyFor("user_a")]: new Response(JSON.stringify({ streams: [{ id: "stream_a_private" }] })),
    })
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify({ streams: [] })))

    const res = await respondToBootstrapRequest(requestAs("user_b"), cache, fetchImpl)

    expect(await res.json()).toEqual({ streams: [] })
    expect(fetchImpl).toHaveBeenCalled()
    // A's copy is still A's: isolation, not deletion.
    expect(cache.store.has(keyFor("user_a"))).toBe(true)
  })

  it("refuses the pre-fetched copy for a fresh-flagged request, matching the unflagged cache key", async () => {
    // The flag rides in the URL because `Request.cache` fidelity inside a
    // service worker varies by engine, and the uncertain engines are phones —
    // the devices this protects. The entry is stored without the flag, so the
    // lookup must strip it before deleting.
    const cache = fakeCache({ [keyFor("user_a")]: new Response("cached") })
    const fetchImpl = vi.fn(async () => new Response("network"))

    const res = await respondToBootstrapRequest(requestAs("user_a", { extraParams: "&fresh=1" }), cache, fetchImpl)

    expect(await res.text()).toBe("network")
    expect(cache.store.has(keyFor("user_a"))).toBe(false)
  })
})
