import { test, expect, type Request } from "@playwright/test"
import { loginAndCreateWorkspace } from "./helpers"

/**
 * Tests for 404 stream handling.
 *
 * Verifies that:
 * 1. Navigating to a non-existent stream shows an error page
 * 2. No continuous 404 requests are made (the bug we're fixing)
 */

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
        { timeout: 5000 }
      )
      .toBeGreaterThanOrEqual(1000)
  }

  test("should show error page for non-existent stream without continuous requests", async ({ page }) => {
    // Track all bootstrap requests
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

    // Get the current URL to extract workspaceId
    const url = page.url()
    const workspaceIdMatch = url.match(/\/w\/([^/]+)/)
    expect(workspaceIdMatch).toBeTruthy()
    const workspaceId = workspaceIdMatch![1]

    // Clear previous requests before navigating to non-existent stream
    bootstrapRequests.length = 0

    // Navigate to a non-existent stream
    const nonExistentStreamId = "stream_01NONEXISTENT000000000000"
    await page.goto(`/w/${workspaceId}/s/${nonExistentStreamId}`)

    // Wait for the error page to appear
    await expect(page.getByText("The Thread Has Broken")).toBeVisible({ timeout: 10000 })
    await expect(page.getByText("The path you seek has faded")).toBeVisible()

    // Count how many bootstrap requests were made for the non-existent stream
    const getNonExistentRequestCount = () =>
      bootstrapRequests.filter((r) => r.url().includes(nonExistentStreamId)).length
    await waitForStableRequestCount(getNonExistentRequestCount)
    const nonExistentRequestCount = getNonExistentRequestCount()

    // Should only have 1 request (the initial fetch that returned 404)
    // If there are more, we have a continuous request loop bug
    console.log(`Bootstrap requests for non-existent stream: ${nonExistentRequestCount}`)
    expect(nonExistentRequestCount).toBeLessThanOrEqual(2) // Allow 2 for potential StrictMode double-render

    // Verify we can navigate back to a working page (Button asChild wraps a Link, so role is "link")
    await page.getByRole("link", { name: "Return to Workspace" }).click()
    await expect(page.getByRole("button", { name: "+ New Scratchpad" })).toBeVisible()
  })
})
