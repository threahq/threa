import { describe, expect, it } from "vitest"
import {
  BOT_API_KEY_ELIGIBLE_SCOPES,
  USER_API_KEY_ELIGIBLE_SCOPES,
  isApiKeyAdminScope,
  type ApiKeyKind,
} from "@threahq/types"
import {
  API_KEY_SCOPE_GROUPS,
  API_KEY_SCOPE_GROUPS_BY_KIND,
  API_KEY_SCOPE_PRESETS,
  areaLevel,
  groupLevel,
  matchingPreset,
  withAreaLevel,
  withGroupLevel,
} from "./api-key-scopes"

const areas = API_KEY_SCOPE_GROUPS.flatMap((group) => group.areas)
const area = (id: string) => areas.find((a) => a.id === id)!
const group = (id: string) => API_KEY_SCOPE_GROUPS.find((g) => g.id === id)!

describe("API key scope areas", () => {
  it("place every non-admin permission in exactly one area, and offer each key kind only the areas it can hold", () => {
    const placedFor = (kind: ApiKeyKind) =>
      API_KEY_SCOPE_GROUPS_BY_KIND[kind].flatMap((g) => g.areas.flatMap((a) => [...a.read, ...a.write])).sort()
    const userNonAdmin = USER_API_KEY_ELIGIBLE_SCOPES.filter((scope) => !isApiKeyAdminScope(scope))
    expect({
      all: areas.flatMap((a) => [...a.read, ...a.write]).sort(),
      user: placedFor("user"),
      bot: placedFor("bot"),
    }).toEqual({
      all: [...userNonAdmin].sort(),
      user: [...userNonAdmin].sort(),
      bot: [...BOT_API_KEY_ELIGIBLE_SCOPES].sort(),
    })
  })

  it("treat a write-only area as none or write, so a group set to read leaves it off", () => {
    const personal = area("personal-bots")
    const written = withAreaLevel(new Set<string>(), personal, "write")
    const agentsRead = withGroupLevel(written, group("agents"), "read")
    expect({
      written: [...written],
      level: areaLevel(personal, written),
      readAsNone: [...withAreaLevel(written, personal, "read")],
      agentsRead: agentsRead.has("bots:create:personal"),
      agentsLevel: groupLevel(group("agents"), agentsRead),
    }).toEqual({
      written: ["bots:create:personal"],
      level: "write",
      readAsNone: [],
      agentsRead: false,
      agentsLevel: "read",
    })
  })

  it("still match a preset when admin scopes are held alongside it", () => {
    const full = API_KEY_SCOPE_PRESETS.find((p) => p.id === "full")!
    expect(matchingPreset(new Set([...full.scopes, "workspace:admin"]))?.id).toBe("full")
  })

  it("set an area's level without touching other permissions, write including read", () => {
    const start = new Set(["streams:read", "bots:manage"])
    const write = withAreaLevel(start, area("messages"), "write")
    const read = withAreaLevel(write, area("messages"), "read")
    const none = withAreaLevel(read, area("messages"), "none")
    expect({
      write: [...write].sort(),
      read: [...read].sort(),
      none: [...none].sort(),
      levels: [
        areaLevel(area("messages"), write),
        areaLevel(area("messages"), read),
        areaLevel(area("messages"), none),
      ],
    }).toEqual({
      write: ["bots:manage", "messages:read", "messages:write", "streams:read"],
      read: ["bots:manage", "messages:read", "streams:read"],
      none: ["bots:manage", "streams:read"],
      levels: ["write", "read", "none"],
    })
  })

  it("set a group to write, stopping read-only areas at read, and report the group's level", () => {
    const scopes = withGroupLevel(new Set<string>(), group("workspace"), "write")
    expect({
      scopes: [...scopes].sort(),
      level: groupLevel(group("workspace"), scopes),
      mixed: groupLevel(group("workspace"), withAreaLevel(scopes, area("labels"), "none")),
    }).toEqual({
      scopes: ["labels:read", "labels:write", "memos:read", "users:read"],
      level: "write",
      mixed: null,
    })
  })
})
