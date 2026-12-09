import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import * as Y from "yjs"
import { applyAwarenessUpdate, Awareness, encodeAwarenessUpdate } from "y-protocols/awareness"
import { base64ToBytes, bytesToBase64 } from "@threahq/crypto"
import type { DocAwarenessPayload } from "@threahq/types"
import { getPresenceColor } from "@/lib/avatar-color"
import { DocPresence, PRESENCE_SEND_WINDOW_MS, type PresenceUser } from "./doc-presence"

const WORKSPACE_ID = "ws_1"
const DOC_ID = "stream_doc"
const ME = { userId: "usr_me", name: "Me" }
const ALICE = { userId: "usr_alice", name: "Alice" }
const BOB = { userId: "usr_bob", name: "Bob" }
const CARA = { userId: "usr_cara", name: "Cara" }

/** What a peer renders for a user: the colour always derives from the id. */
function seen(user: { userId: string; name: string }): PresenceUser {
  return { ...user, color: getPresenceColor(user.userId) }
}

const cleanups: Array<() => void> = []

function createPresence() {
  const sent: DocAwarenessPayload[] = []
  const presence = new DocPresence({
    ydoc: new Y.Doc(),
    workspaceId: WORKSPACE_ID,
    docId: DOC_ID,
    send: (payload) => sent.push(payload),
  })
  cleanups.push(() => presence.destroy())
  return { presence, sent }
}

function createAwareness(): Awareness {
  const awareness = new Awareness(new Y.Doc())
  cleanups.push(() => awareness.destroy())
  return awareness
}

/** A remote client's current state, as the server would relay it. */
function frameOf(awareness: Awareness, docId = DOC_ID): DocAwarenessPayload {
  return {
    workspaceId: WORKSPACE_ID,
    docId,
    update: bytesToBase64(encodeAwarenessUpdate(awareness, [awareness.clientID])),
  }
}

function remoteFrame(user: unknown, docId = DOC_ID): DocAwarenessPayload {
  const awareness = createAwareness()
  awareness.setLocalStateField("user", user)
  return frameOf(awareness, docId)
}

/** The local state a fresh peer holds for `presence` after receiving `frames`. */
function stateSeenByPeer(presence: DocPresence, frames: DocAwarenessPayload[]) {
  const peer = createAwareness()
  for (const frame of frames) applyAwarenessUpdate(peer, base64ToBytes(frame.update), "test")
  return peer.getStates().get(presence.awareness.clientID)
}

/** Clients in one doc room: every frame reaches every other member once `settle` runs. */
function createRoom() {
  const members: DocPresence[] = []
  const queue: Array<{ from: DocPresence; frame: DocAwarenessPayload }> = []
  const sentBy = new Map<DocPresence, number>()
  const join = (user: { userId: string; name: string }) => {
    const presence: DocPresence = new DocPresence({
      ydoc: new Y.Doc(),
      workspaceId: WORKSPACE_ID,
      docId: DOC_ID,
      send: (frame) => {
        sentBy.set(presence, (sentBy.get(presence) ?? 0) + 1)
        queue.push({ from: presence, frame })
      },
    })
    cleanups.push(() => presence.destroy())
    members.push(presence)
    presence.setLocalUser(user)
    return presence
  }
  const settle = () => {
    for (let round = 0; round < 10; round++) {
      vi.advanceTimersByTime(PRESENCE_SEND_WINDOW_MS)
      if (queue.length === 0) return
      for (const { from, frame } of queue.splice(0))
        for (const member of members) if (member !== from) member.receive(frame)
    }
    throw new Error("presence never settled")
  }
  const dropInFlight = () => {
    vi.advanceTimersByTime(PRESENCE_SEND_WINDOW_MS)
    queue.splice(0)
  }
  const framesSent = () => members.map((member) => sentBy.get(member) ?? 0)
  return { members, join, settle, dropInFlight, framesSent, resetCounts: () => sentBy.clear() }
}

/** What y-protocols' 15 s renewal does; its clock is lib0's captured Date.now, which fake timers cannot move. */
function renew(presence: DocPresence) {
  presence.awareness.setLocalState(presence.awareness.getLocalState())
}

const peerIds = (presence: DocPresence) => presence.peers().map((peer) => peer.userId)

/** A caret in the shape y-prosemirror writes: both ends a Yjs relative position. */
function caret(clock: number) {
  const at = { item: { client: 1, clock }, assoc: 0 }
  return { anchor: at, head: at }
}

beforeEach(() => {
  vi.useFakeTimers()
})

afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup()
  vi.useRealTimers()
})

describe("DocPresence", () => {
  it("should send one frame carrying the local user when the send window ends", () => {
    const { presence, sent } = createPresence()

    presence.setLocalUser(ME)
    expect(sent).toEqual([])
    vi.advanceTimersByTime(PRESENCE_SEND_WINDOW_MS)

    expect({
      frames: sent.map(({ workspaceId, docId }) => ({ workspaceId, docId })),
      state: stateSeenByPeer(presence, sent),
    }).toEqual({
      frames: [{ workspaceId: WORKSPACE_ID, docId: DOC_ID }],
      state: { user: seen(ME) },
    })
  })

  it("should list one peer per user and never the local client when frames arrive for this doc", () => {
    const { presence } = createPresence()
    presence.setLocalUser(ME)
    const listener = vi.fn()
    presence.subscribe(listener)

    presence.receive(remoteFrame(ALICE))
    presence.receive(remoteFrame(ALICE))

    expect({
      peers: presence.peers(),
      stable: presence.peers() === presence.peers(),
      notified: listener.mock.calls.length > 0,
    }).toEqual({ peers: [seen(ALICE)], stable: true, notified: true })
  })

  it("should drop a peer colour, undecodable caret, multi-state frame and own-clientID frame when it arrives", () => {
    const { presence } = createPresence()
    presence.setLocalUser(ME)
    vi.advanceTimersByTime(PRESENCE_SEND_WINDOW_MS)

    const alice = createAwareness()
    const aliceOnWire = { ...ALICE, color: "#000;background:url(https://x)" }
    const carets = [
      1,
      { anchor: {}, head: {} },
      { anchor: { item: { client: "x", clock: "y" } }, head: caret(1).head },
      { anchor: { item: { client: 1, clock: -1 } }, head: caret(1).head },
      { anchor: { item: { client: 1, clock: 0.5 } }, head: caret(1).head },
    ].map((cursor) => {
      alice.setLocalState({ user: aliceOnWire, cursor })
      presence.receive(frameOf(alice))
      return presence.awareness.getStates().get(alice.clientID)?.cursor
    })

    const malformedUser = createAwareness()
    malformedUser.setLocalState({ user: { userId: 1, name: "One" }, cursor: caret(1) })
    presence.receive(frameOf(malformedUser))

    const carrier = createAwareness()
    carrier.setLocalStateField("user", BOB)
    const stowaway = createAwareness()
    stowaway.setLocalStateField("user", CARA)
    applyAwarenessUpdate(carrier, encodeAwarenessUpdate(stowaway, [stowaway.clientID]), "test")
    presence.receive({
      workspaceId: WORKSPACE_ID,
      docId: DOC_ID,
      update: bytesToBase64(encodeAwarenessUpdate(carrier, [carrier.clientID, stowaway.clientID])),
    })

    const forgedDoc = new Y.Doc()
    forgedDoc.clientID = presence.awareness.clientID
    const forged = new Awareness(forgedDoc)
    cleanups.push(() => forged.destroy())
    const localClock = presence.awareness.meta.get(presence.awareness.clientID)!.clock
    for (let clock = 0; clock <= localClock; clock++)
      forged.setLocalState({ user: { userId: "usr_evil", name: "Evil" } })
    presence.receive(frameOf(forged))

    const receiveGarbage = () => {
      presence.receive({ workspaceId: WORKSPACE_ID, docId: DOC_ID, update: "%%% not base64 %%%" })
      presence.receive({ workspaceId: WORKSPACE_ID, docId: DOC_ID, update: bytesToBase64(new Uint8Array([5, 1])) })
    }
    expect(receiveGarbage).not.toThrow()
    vi.advanceTimersByTime(PRESENCE_SEND_WINDOW_MS)

    expect({
      peers: presence.peers(),
      carets,
      malformedUserKept: presence.awareness.getStates().has(malformedUser.clientID),
      local: presence.awareness.getLocalState(),
    }).toEqual({
      peers: [seen(ALICE)],
      carets: [null, null, null, null, null],
      malformedUserKept: false,
      local: { user: seen(ME) },
    })
  })

  it("should send the removal synchronously when destroyed", () => {
    const { presence, sent } = createPresence()
    presence.setLocalUser(ME)
    vi.advanceTimersByTime(PRESENCE_SEND_WINDOW_MS)

    presence.destroy()

    expect({ frames: sent.length, state: stateSeenByPeer(presence, sent) }).toEqual({ frames: 2, state: undefined })
  })

  it("should withdraw the local client at once and reappear with the same state when restored", () => {
    const { presence, sent } = createPresence()
    presence.setLocalUser(ME)
    presence.awareness.setLocalStateField("cursor", caret(4))
    vi.advanceTimersByTime(PRESENCE_SEND_WINDOW_MS)

    presence.withdraw()
    const afterWithdraw = stateSeenByPeer(presence, sent)
    presence.restore()
    vi.advanceTimersByTime(PRESENCE_SEND_WINDOW_MS)

    expect({ afterWithdraw, afterRestore: stateSeenByPeer(presence, sent) }).toEqual({
      afterWithdraw: undefined,
      afterRestore: { user: seen(ME), cursor: caret(4) },
    })
  })

  it("should converge in one round and stay quiet on renewals when a newcomer joins three peers", () => {
    const room = createRoom()
    for (const user of [ALICE, BOB, CARA]) {
      room.join(user)
      room.settle()
    }
    room.resetCounts()

    room.join(ME)
    room.settle()
    const joinFrames = room.framesSent()
    const converged = room.members.map((member) => peerIds(member).sort())
    room.resetCounts()

    for (const member of room.members) renew(member)
    room.settle()

    expect({ joinFrames, converged, renewalFrames: room.framesSent() }).toEqual({
      joinFrames: [1, 1, 1, 2],
      converged: [
        ["usr_bob", "usr_cara", "usr_me"],
        ["usr_alice", "usr_cara", "usr_me"],
        ["usr_alice", "usr_bob", "usr_me"],
        ["usr_alice", "usr_bob", "usr_cara"],
      ],
      renewalFrames: [1, 1, 1, 1],
    })
  })
})
