import { afterEach, describe, expect, it, mock, spyOn } from "bun:test"
import type { PoolClient } from "pg"
import {
  DEFAULT_SIDEBAR_CONFIG,
  DEFAULT_QUICK_LINKS,
  SIDEBAR_CONFIG_VERSION,
  QUICK_LINKS_SECTION_ID,
  type SidebarConfig,
} from "@threahq/types"
import { SidebarConfigService } from "./service"
import { SidebarConfigRepository } from "./repository"
import { updateSidebarConfigSchema } from "./handlers"
import { OutboxRepository } from "../../lib/outbox"
import * as dbModule from "../../db"

const WORKSPACE_ID = "ws_1"
const USER_ID = "usr_1"

function setupService() {
  spyOn(dbModule, "withTransaction").mockImplementation(async (_pool: any, fn: any) => fn({} as PoolClient))
  return new SidebarConfigService({} as any)
}

describe("SidebarConfigService.getConfig", () => {
  afterEach(() => mock.restore())

  it("falls back to the default config when none is stored", async () => {
    const service = setupService()
    spyOn(SidebarConfigRepository, "find").mockResolvedValue(null)

    const config = await service.getConfig(WORKSPACE_ID, USER_ID)

    expect(config).toEqual(DEFAULT_SIDEBAR_CONFIG)
  })

  it("migrates a pre-v2 document: boolean enabled → visibility, and adds the quick-links section", async () => {
    const service = setupService()
    spyOn(SidebarConfigRepository, "find").mockResolvedValue({
      basePreset: "smart",
      sections: [{ id: "recent", spec: { kind: "smart", bucket: "recent" } }],
      quickLinks: [
        { key: "drafts", enabled: false },
        { key: "saved", enabled: true },
      ],
    } as unknown as SidebarConfig)

    const config = await service.getConfig(WORKSPACE_ID, USER_ID)

    expect(config.version).toBe(SIDEBAR_CONFIG_VERSION)
    expect(config.sections[0]).toEqual({ id: QUICK_LINKS_SECTION_ID, spec: { kind: "quicklinks" } })
    expect(config.quickLinks.find((l) => l.key === "drafts")?.visibility).toBe("hidden")
    expect(config.quickLinks.find((l) => l.key === "saved")?.visibility).toBe("show")
  })

  it("should load a stored config without the board link with Board first in quick links", async () => {
    const service = setupService()
    spyOn(SidebarConfigRepository, "find").mockResolvedValue({
      ...DEFAULT_SIDEBAR_CONFIG,
      quickLinks: DEFAULT_QUICK_LINKS.filter((link) => link.key !== "board"),
    })

    const config = await service.getConfig(WORKSPACE_ID, USER_ID)

    expect(config.quickLinks).toEqual(DEFAULT_QUICK_LINKS)
  })
})

describe("SidebarConfigService.updateConfig", () => {
  afterEach(() => mock.restore())

  it("persists the config and emits an author-scoped sidebar_config:updated event", async () => {
    const service = setupService()

    const upsert = spyOn(SidebarConfigRepository, "upsert").mockResolvedValue(undefined)
    const outboxInsert = spyOn(OutboxRepository, "insert").mockResolvedValue({} as any)

    const next: SidebarConfig = {
      version: SIDEBAR_CONFIG_VERSION,
      basePreset: "all",
      sections: [
        { id: QUICK_LINKS_SECTION_ID, spec: { kind: "quicklinks" } },
        { id: "channels", spec: { kind: "type", streamType: "channel" } },
      ],
      quickLinks: [
        { key: "drafts", visibility: "show" },
        { key: "board", visibility: "hidden" },
        ...DEFAULT_QUICK_LINKS.filter((link) => link.key !== "drafts" && link.key !== "board"),
      ],
    }
    const result = await service.updateConfig(WORKSPACE_ID, USER_ID, next)

    expect(result).toEqual(next)
    expect(upsert).toHaveBeenCalledWith(expect.anything(), WORKSPACE_ID, USER_ID, next)
    expect(outboxInsert).toHaveBeenCalledWith(expect.anything(), "sidebar_config:updated", {
      workspaceId: WORKSPACE_ID,
      authorId: USER_ID,
      sidebarConfig: next,
    })
  })
})

describe("updateSidebarConfigSchema", () => {
  it("tolerates a retired quick-link key instead of 400ing the PATCH", () => {
    const result = updateSidebarConfigSchema.safeParse({
      basePreset: "smart",
      sections: [{ id: QUICK_LINKS_SECTION_ID, spec: { kind: "quicklinks" } }],
      quickLinks: [
        { key: "legacy", visibility: "show" },
        { key: "drafts", visibility: "show" },
      ],
    })
    expect(result.success).toBe(true)
  })

  it("rejects a custom section with a blank name", () => {
    const result = updateSidebarConfigSchema.safeParse({
      basePreset: "smart",
      sections: [{ id: "custom:x", spec: { kind: "custom", sectionId: "x", name: "   ", streamIds: [] } }],
    })
    expect(result.success).toBe(false)
  })
})
