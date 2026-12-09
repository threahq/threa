import { describe, test, expect, beforeAll, afterAll } from "bun:test"
import { Pool } from "pg"
import { WorkspaceIntegrationProviders } from "@threahq/types"
import { setupTestDatabase, withTestTransaction } from "./setup"
import {
  WorkspaceIntegrationRepository,
  type UpsertWorkspaceIntegrationParams,
} from "../../src/features/workspace-integrations/repository"
import { workspaceIntegrationId } from "../../src/lib/id"

const WS = "ws_multi_install"

function githubUpsert(overrides: Partial<UpsertWorkspaceIntegrationParams> = {}): UpsertWorkspaceIntegrationParams {
  return {
    id: workspaceIntegrationId(),
    workspaceId: WS,
    provider: WorkspaceIntegrationProviders.GITHUB,
    status: "active",
    credentials: {},
    metadata: {},
    installedBy: "user_1",
    installationId: null,
    ...overrides,
  }
}

describe("workspace_integrations multi-install", () => {
  let pool: Pool

  beforeAll(async () => {
    pool = await setupTestDatabase()
  })

  afterAll(async () => {
    await pool.end()
  })

  test("two GitHub installs coexist for one workspace", async () => {
    await withTestTransaction(pool, async (client) => {
      await WorkspaceIntegrationRepository.upsert(client, githubUpsert({ installationId: "100" }))
      await WorkspaceIntegrationRepository.upsert(client, githubUpsert({ installationId: "200" }))

      const installs = await WorkspaceIntegrationRepository.listByWorkspaceAndProvider(
        client,
        WS,
        WorkspaceIntegrationProviders.GITHUB
      )
      expect(installs.map((i) => i.installationId).sort()).toEqual(["100", "200"])
    })
  })

  test("re-upsert of the same (workspace, provider, installation) updates in place (no second row)", async () => {
    await withTestTransaction(pool, async (client) => {
      const first = await WorkspaceIntegrationRepository.upsert(
        client,
        githubUpsert({ installationId: "300", metadata: { organizationName: "before" } })
      )
      const second = await WorkspaceIntegrationRepository.upsert(
        client,
        githubUpsert({ installationId: "300", metadata: { organizationName: "after" } })
      )

      const installs = await WorkspaceIntegrationRepository.listByWorkspaceAndProvider(
        client,
        WS,
        WorkspaceIntegrationProviders.GITHUB
      )
      expect(installs).toHaveLength(1)
      expect(second.id).toBe(first.id)
      expect(second.version).toBe(first.version + 1)
      expect(second.metadata.organizationName).toBe("after")
    })
  })

  test("scoped update touches EXACTLY ONE of two installs", async () => {
    await withTestTransaction(pool, async (client) => {
      const a = await WorkspaceIntegrationRepository.upsert(client, githubUpsert({ installationId: "100" }))
      const b = await WorkspaceIntegrationRepository.upsert(client, githubUpsert({ installationId: "200" }))

      const updated = await WorkspaceIntegrationRepository.update(
        client,
        WS,
        WorkspaceIntegrationProviders.GITHUB,
        "100",
        { status: "inactive" }
      )
      expect(updated?.id).toBe(a.id)

      const afterA = await WorkspaceIntegrationRepository.findByWorkspaceAndId(client, WS, a.id)
      const afterB = await WorkspaceIntegrationRepository.findByWorkspaceAndId(client, WS, b.id)
      expect(afterA?.status).toBe("inactive")
      expect(afterB?.status).toBe("active")
    })
  })

  test("Linear org switch replaces the single row via id-keyed upsert (no PK collision, no second row)", async () => {
    await withTestTransaction(pool, async (client) => {
      const linearRow = (id: string, installationId: string): UpsertWorkspaceIntegrationParams => ({
        id,
        workspaceId: WS,
        provider: WorkspaceIntegrationProviders.LINEAR,
        status: "active",
        credentials: {},
        metadata: { organizationId: installationId },
        installedBy: "user_1",
        installationId,
      })

      const orgA = await WorkspaceIntegrationRepository.upsert(
        client,
        linearRow(workspaceIntegrationId(), "orgA"),
        "id"
      )
      const switched = await WorkspaceIntegrationRepository.upsert(client, linearRow(orgA.id, "orgB"), "id")

      const rows = await WorkspaceIntegrationRepository.listByWorkspaceAndProvider(
        client,
        WS,
        WorkspaceIntegrationProviders.LINEAR
      )
      expect(rows).toHaveLength(1)
      expect(switched.id).toBe(orgA.id)
      expect(rows[0].installationId).toBe("orgB")
    })
  })
})
