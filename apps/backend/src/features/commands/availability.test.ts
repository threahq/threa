import { describe, expect, it } from "bun:test"
import { ASIDE_COMMAND, type CommandInfo, type StreamType } from "@threahq/types"
import type { BotRuntimeInstance } from "../bot-runtimes"
import type { Stream } from "../streams"
import {
  isClientActionAvailableInStream,
  resolveAdvertisedSessionControlCommandNames,
  supervisorHeldPresenceExpired,
} from "./availability"
import { listClientActionCommandInfos } from "./catalog"

function presence(capabilities: Record<string, unknown>): BotRuntimeInstance {
  return { capabilities } as BotRuntimeInstance
}

describe("session-control command advertisement", () => {
  it("should offer reattach only when the runtime advertises it", () => {
    const advertised = (commands: string[]) =>
      resolveAdvertisedSessionControlCommandNames(
        presence({ supportsSessionControlCommands: true, sessionControlCommands: commands })
      )
    expect({
      supported: advertised(["reattach"]).has("reattach"),
      unsupported: advertised(["stop"]).has("reattach"),
    }).toEqual({ supported: true, unsupported: false })
  })
})

describe("client-action command availability", () => {
  const aside = listClientActionCommandInfos().find((info) => info.clientActionId === ASIDE_COMMAND) as CommandInfo
  const stream = (type: StreamType, overrides: Partial<Stream> = {}): Stream =>
    ({ id: `stream_${type}`, type, ...overrides }) as Stream

  it("offers /aside on channel, dm, scratchpad and thread hosts only", () => {
    const types: StreamType[] = ["channel", "dm", "scratchpad", "thread", "system", "aside"]
    expect(types.map((type) => isClientActionAvailableInStream(aside, stream(type)))).toEqual([
      true,
      true,
      true,
      true,
      false,
      false,
    ])
  })

  it("never offers /aside on a read-only (archived) host", () => {
    expect(isClientActionAvailableInStream(aside, stream("channel"), { asideHost: false })).toBe(false)
    expect(isClientActionAvailableInStream(aside, stream("channel"), { asideHost: true })).toBe(true)
  })

  it("never offers /aside on an end-to-end encrypted host", () => {
    expect(isClientActionAvailableInStream(aside, stream("scratchpad", { e2eEnabled: true }))).toBe(false)
  })
})

describe("supervisor-held presence freshness", () => {
  const held = (lastSeenAt: Date, capabilities: Record<string, unknown> = { supervisorHeld: true }) =>
    ({ capabilities, lastSeenAt }) as BotRuntimeInstance
  const now = new Date("2026-09-19T12:00:00.000Z").getTime()
  const minutesAgo = (minutes: number) => new Date(now - minutes * 60_000)

  it("expires held presence the supervisor stopped refreshing", () => {
    expect(supervisorHeldPresenceExpired(held(minutesAgo(4)), now)).toBe(false)
    expect(supervisorHeldPresenceExpired(held(minutesAgo(6)), now)).toBe(true)
  })

  it("never expires presence a session posted for itself", () => {
    expect(supervisorHeldPresenceExpired(held(minutesAgo(600), {}), now)).toBe(false)
    expect(supervisorHeldPresenceExpired(held(minutesAgo(600), { supervisorHeld: "yes" }), now)).toBe(false)
  })
})
