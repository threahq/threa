import type * as Y from "yjs"
import { createDecoder, readVarUint } from "lib0/decoding"
import { applyAwarenessUpdate, Awareness, encodeAwarenessUpdate, modifyAwarenessUpdate } from "y-protocols/awareness"
import { base64ToBytes, bytesToBase64 } from "@threahq/crypto"
import type { DocAwarenessPayload } from "@threahq/types"
import { getPresenceColor } from "@/lib/avatar-color"

export const PRESENCE_SEND_WINDOW_MS = 50

export interface PresenceUser {
  userId: string
  name: string
  color: string
}

interface AwarenessChange {
  added: number[]
  updated: number[]
  removed: number[]
}

interface ClientRef {
  client: number
  clock: number
}

const isCounter = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 0

function isClientRef(value: unknown): value is ClientRef {
  return (
    typeof value === "object" &&
    value !== null &&
    isCounter((value as ClientRef).client) &&
    isCounter((value as ClientRef).clock)
  )
}

function isRelativePositionJson(value: unknown): boolean {
  if (typeof value !== "object" || value === null) return false
  const { type, tname, item, assoc } = value as Record<string, unknown>
  return (
    (isClientRef(item) || isClientRef(type) || typeof tname === "string") &&
    (item == null || isClientRef(item)) &&
    (type == null || isClientRef(type)) &&
    (tname == null || typeof tname === "string") &&
    (assoc == null || typeof assoc === "number")
  )
}

function sanitizeState(state: unknown): Record<string, unknown> | null {
  if (typeof state !== "object" || state === null) return null
  const { user, cursor } = state as { user?: unknown; cursor?: unknown }
  if (typeof user !== "object" || user === null) return null
  const { userId, name } = user as { userId?: unknown; name?: unknown }
  if (typeof userId !== "string" || typeof name !== "string") return null
  const { anchor, head } = (cursor ?? {}) as { anchor?: unknown; head?: unknown }
  return {
    user: { userId, name, color: getPresenceColor(userId) },
    cursor: isRelativePositionJson(anchor) && isRelativePositionJson(head) ? cursor : null,
  }
}

function samePeers(a: PresenceUser[], b: PresenceUser[]): boolean {
  return (
    a.length === b.length &&
    a.every((peer, i) => peer.userId === b[i].userId && peer.name === b[i].name && peer.color === b[i].color)
  )
}

export class DocPresence {
  readonly awareness: Awareness
  private readonly workspaceId: string
  private readonly docId: string
  private readonly send: (payload: DocAwarenessPayload) => void
  private readonly listeners = new Set<() => void>()
  private sendTimer: ReturnType<typeof setTimeout> | null = null
  private peersSnapshot: PresenceUser[] | null = null
  private stateBeforeWithdraw: Record<string, unknown> | null = null

  constructor(params: {
    ydoc: Y.Doc
    workspaceId: string
    docId: string
    send: (payload: DocAwarenessPayload) => void
  }) {
    this.workspaceId = params.workspaceId
    this.docId = params.docId
    this.send = params.send
    this.awareness = new Awareness(params.ydoc)
    this.awareness.on("change", this.onChange)
    this.awareness.on("update", this.onUpdate)
  }

  setLocalUser(user: { userId: string; name: string } | null): void {
    this.awareness.setLocalStateField("user", user && { ...user, color: getPresenceColor(user.userId) })
  }

  receive = (payload: DocAwarenessPayload): void => {
    if (payload.workspaceId !== this.workspaceId || payload.docId !== this.docId) return
    const known = new Set(this.awareness.getStates().keys())
    try {
      const bytes = base64ToBytes(payload.update)
      const header = createDecoder(bytes)
      if (readVarUint(header) !== 1 || readVarUint(header) === this.awareness.clientID) return
      applyAwarenessUpdate(this.awareness, modifyAwarenessUpdate(bytes, sanitizeState), this)
    } catch {
      return
    }
    if ([...this.awareness.getStates().keys()].some((clientId) => !known.has(clientId))) this.announce()
  }

  withdraw = (): void => {
    const state = this.awareness.getLocalState()
    if (!state) return
    this.stateBeforeWithdraw = state
    this.awareness.setLocalState(null)
  }

  restore = (): void => {
    const state = this.stateBeforeWithdraw
    if (!state) return
    this.stateBeforeWithdraw = null
    this.awareness.setLocalState(state)
  }

  resend(): void {
    this.announce()
    this.sendNow()
  }

  peers = (): PresenceUser[] => {
    this.peersSnapshot ??= this.computePeers()
    return this.peersSnapshot
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  destroy(): void {
    this.clearSendTimer()
    this.listeners.clear()
    this.awareness.destroy()
  }

  private computePeers(): PresenceUser[] {
    const local = this.awareness.clientID
    const localUserId = (this.awareness.getLocalState()?.user as PresenceUser | null | undefined)?.userId
    const byUserId = new Map<string, PresenceUser>()
    for (const [clientId, state] of this.awareness.getStates()) {
      const user = (state as { user?: PresenceUser | null }).user
      if (clientId === local || !user || user.userId === localUserId || byUserId.has(user.userId)) continue
      byUserId.set(user.userId, user)
    }
    return [...byUserId.values()]
  }

  private onChange = (): void => {
    const next = this.computePeers()
    if (this.peersSnapshot && samePeers(this.peersSnapshot, next)) return
    this.peersSnapshot = next
    for (const listener of this.listeners) listener()
  }

  private onUpdate = ({ added, updated, removed }: AwarenessChange): void => {
    const local = this.awareness.clientID
    if (removed.includes(local)) return this.sendNow()
    if (added.includes(local) || updated.includes(local)) this.scheduleSend()
  }

  private announce(): void {
    const state = this.awareness.getLocalState()
    if (state) this.awareness.setLocalState(state)
  }

  private scheduleSend(): void {
    this.sendTimer ??= setTimeout(() => {
      this.sendTimer = null
      this.sendLocalState()
    }, PRESENCE_SEND_WINDOW_MS)
  }

  private sendNow(): void {
    this.clearSendTimer()
    this.sendLocalState()
  }

  private sendLocalState(): void {
    const state = this.awareness.getLocalState()
    if (state && !state.user) return
    this.send({
      workspaceId: this.workspaceId,
      docId: this.docId,
      update: bytesToBase64(encodeAwarenessUpdate(this.awareness, [this.awareness.clientID])),
    })
  }

  private clearSendTimer(): void {
    if (this.sendTimer) clearTimeout(this.sendTimer)
    this.sendTimer = null
  }
}
