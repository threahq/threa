import { test, expect, type Page } from "@playwright/test"
import { currentAccount, expectApiOk, loginAndCreateWorkspace } from "./helpers"
import { workspaceIdFrom } from "./account-fixtures"

test.describe.configure({ timeout: 240_000 })

async function serverDraftBodies(page: Page, workspaceId: string): Promise<string> {
  const response = await page.request.get(`/api/workspaces/${workspaceId}/drafts`)
  await expectApiOk(response, "List drafts")
  return await response.text()
}

async function seedLegacyDatabase(page: Page, accountId: string, leakedName: string): Promise<void> {
  await page.evaluate(
    async ({ dbName, name }) => {
      await new Promise<void>((resolve, reject) => {
        const request = indexedDB.open(dbName, 1)
        request.onupgradeneeded = () => {
          request.result.createObjectStore("workspaces", { keyPath: "id" })
        }
        request.onerror = () => reject(request.error)
        request.onsuccess = () => {
          const database = request.result
          const tx = database.transaction("workspaces", "readwrite")
          tx.objectStore("workspaces").put({
            id: "workspace_from_an_unknown_account",
            name,
            slug: "leaked",
            createdAt: "2026-01-01T00:00:00Z",
            updatedAt: "2026-01-01T00:00:00Z",
            _cachedAt: Date.now(),
          })
          tx.oncomplete = () => {
            database.close()
            resolve()
          }
          tx.onerror = () => reject(tx.error)
        }
      })
    },
    { dbName: `threa_${accountId}`, name: leakedName }
  )
}

async function legacyDatabaseRowCount(page: Page, accountId: string): Promise<number> {
  return page.evaluate(async (dbName) => {
    return await new Promise<number>((resolve) => {
      const request = indexedDB.open(dbName)
      request.onerror = () => resolve(-1)
      request.onsuccess = () => {
        const database = request.result
        if (!database.objectStoreNames.contains("workspaces")) {
          database.close()
          resolve(-1)
          return
        }
        const count = database.transaction("workspaces", "readonly").objectStore("workspaces").count()
        count.onsuccess = () => {
          database.close()
          resolve(count.result)
        }
        count.onerror = () => {
          database.close()
          resolve(-1)
        }
      }
    })
  }, `threa_${accountId}`)
}

test.describe("Local state an upgrade inherits", () => {
  test("should never reveal or replay content whose owner is unknown, and never destroy it", async ({ page }) => {
    const { testId } = await loginAndCreateWorkspace(page, "legacy-upgrade")
    const workspaceId = workspaceIdFrom(page)
    const accountId = (await currentAccount(page)).id

    const stagedBody = `staged-by-nobody-${testId}`
    const leakedWorkspaceName = `LEAKED-WORKSPACE-${testId}`
    const legacyStagingKey = `threa:draft-stage:${workspaceId}:stream_legacy_${testId}`

    await page.evaluate(
      ({ key, text }) => {
        localStorage.setItem(
          key,
          JSON.stringify({
            contentJson: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text }] }] },
            clientUpdatedAt: Date.now(),
          })
        )
      },
      { key: legacyStagingKey, text: stagedBody }
    )
    await seedLegacyDatabase(page, accountId, leakedWorkspaceName)

    await page.goto(`/w/${workspaceId}`)
    await expect(page.getByRole("navigation", { name: "Sidebar navigation" })).toBeVisible({ timeout: 30_000 })
    await expect(page.getByText(stagedBody)).toHaveCount(0, { timeout: 15_000 })
    await expect(page.getByText(leakedWorkspaceName)).toHaveCount(0)

    expect(await serverDraftBodies(page, workspaceId)).not.toContain(stagedBody)

    const databases = await page.evaluate(async () =>
      (await indexedDB.databases()).map((entry) => entry.name).filter((name): name is string => !!name)
    )
    expect(databases).toContain(`threa_v2_${accountId}`)

    expect(await page.evaluate((key) => localStorage.getItem(key), legacyStagingKey)).toContain(stagedBody)
    expect(await legacyDatabaseRowCount(page, accountId)).toBe(1)
  })
})
