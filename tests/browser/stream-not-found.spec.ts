import { test, expect, type Request } from "@playwright/test"
import { loginAndCreateWorkspace } from "./helpers"

test.describe("Stream Not Found", () => {
  async function waitForStableRequestCount(getCount: () => number): Promise<void> {
    let previousCount = getCount()
    let lastChangeAt = Date.now()

    await expect
      .poll(
        () => {
          const currentCount = getCount()
          if (currentCount !== previousCount) {
            previousCount = currentCount
            lastChangeAt = Date.now()
          }
          return Date.now() - lastChangeAt
        },
        { timeout: 15_000 }
      )
      .toBeGreaterThanOrEqual(1000)
  }

  test("should show error page for non-existent stream without continuous requests", async ({ page }) => {
    const bootstrapRequests: Request[] = []
    page.on("request", (request) => {
      if (request.url().includes("/bootstrap")) {
        console.log(`[REQUEST] ${request.url()}`)
        bootstrapRequests.push(request)
      }
    })
    page.on("response", (response) => {
      if (response.url().includes("/bootstrap")) {
        console.log(`[RESPONSE] ${response.status()} ${response.url()}`)
      }
    })

    await loginAndCreateWorkspace(page, "notfound")

    const url = page.url()
    const workspaceIdMatch = url.match(/\/w\/([^/]+)/)
    expect(workspaceIdMatch).toBeTruthy()
    const workspaceId = workspaceIdMatch![1]

    bootstrapRequests.length = 0

    const nonExistentStreamId = "stream_01NONEXISTENT000000000000"
    await page.goto(`/w/${workspaceId}/s/${nonExistentStreamId}`)

    await expect(page.getByText("The Thread Has Broken")).toBeVisible({ timeout: 10000 })
    await expect(page.getByText("The path you seek has faded")).toBeVisible()

    const getNonExistentRequestCount = () =>
      bootstrapRequests.filter((r) => r.url().includes(nonExistentStreamId)).length
    await waitForStableRequestCount(getNonExistentRequestCount)
    const nonExistentRequestCount = getNonExistentRequestCount()

    console.log(`Bootstrap requests for non-existent stream: ${nonExistentRequestCount}`)
    expect(nonExistentRequestCount).toBeLessThanOrEqual(2)

    await page.getByRole("link", { name: "Return to Workspace" }).click()
    await expect(page.getByRole("button", { name: "+ New Scratchpad" })).toBeVisible()
  })
})
