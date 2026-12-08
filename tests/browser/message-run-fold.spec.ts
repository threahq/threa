import { test, expect, type Page } from "@playwright/test"
import { loginAndCreateWorkspace, createChannel, expectApiOk } from "./helpers"

test.describe.configure({ timeout: 120_000 })

const PARAGRAPHS = (label: string) =>
  Array.from(
    { length: 5 },
    (_, i) => `${label} point ${i + 1}: the venue needs a room for twelve, a projector, and a quiet afternoon space.`
  ).join("\n\n")

function conversationId(): string {
  const alphabet = "0123456789ABCDEFGHJKMNPQRSTVWXYZ"
  let out = "01M3"
  while (out.length < 26) out += alphabet[Math.floor(Math.random() * 32)]
  return `conv_${out}`
}

async function send(page: Page, workspaceId: string, streamId: string, content: string, conversation: object) {
  await expectApiOk(
    await page.request.post(`/api/workspaces/${workspaceId}/messages`, { data: { streamId, content, conversation } }),
    "send"
  )
}

/** One author, three tall messages in one conversation: a run that can fold. */
async function seedTallRun(page: Page) {
  await loginAndCreateWorkspace(page, "run-fold")
  await createChannel(page, `run-fold-${Date.now().toString(36)}`)
  const workspaceId = page.url().match(/\/w\/([^/]+)/)![1]
  const streamId = page.url().match(/\/s\/([^/?]+)/)![1]

  const conversation = conversationId()
  await send(page, workspaceId, streamId, PARAGRAPHS("Alpha"), { intent: "new", conversationId: conversation })
  await send(page, workspaceId, streamId, PARAGRAPHS("Bravo"), { intent: "existing", conversationId: conversation })
  await send(page, workspaceId, streamId, PARAGRAPHS("Charlie"), { intent: "existing", conversationId: conversation })

  await expect(page.getByTestId("stream-timeline").getByText("Charlie point 5")).toBeVisible()
  return { workspaceId, streamId }
}

test("a tall same-author run stays open until collapsed, then reopens folded as one", async ({ page }) => {
  await seedTallRun(page)
  const timeline = page.getByTestId("stream-timeline")
  const collapse = timeline.getByRole("button", { name: "Collapse", exact: true })
  await expect(collapse).toHaveCount(1)
  await expect(timeline.getByRole("button", { name: /more messages/ })).toHaveCount(0)

  // The pressed control unmounts on each toggle; focus moves to what replaced it.
  await collapse.click()
  const expand = timeline.getByRole("button", { name: "Show 2 more messages" })
  await expect(expand).toBeFocused()
  await expect(timeline.getByText("Charlie point 1")).toHaveCount(0)

  // Sample every frame of the reopen: the hidden members must never reach a
  // painted frame, so the persisted fold applies before the first paint.
  await page.addInitScript(() => {
    const frames: number[] = []
    ;(window as unknown as { __runFoldFrames: number[] }).__runFoldFrames = frames
    const sample = () => {
      const rows = [...document.querySelectorAll('[data-testid="stream-timeline"] [data-message-id]')].filter((row) =>
        row.checkVisibility({ visibilityProperty: true, opacityProperty: true })
      )
      let bravoOrCharlie = 0
      for (const row of rows) if (/Bravo|Charlie/.test(row.textContent ?? "")) bravoOrCharlie++
      if (rows.length > 0) frames.push(bravoOrCharlie)
      requestAnimationFrame(sample)
    }
    requestAnimationFrame(sample)
  })
  let releaseMembership!: () => void
  const membershipGate = new Promise<void>((resolve) => {
    releaseMembership = resolve
  })
  let membershipRequested = false
  const membershipRoute = "**/api/workspaces/*/streams/*/conversations*"
  await page.route(membershipRoute, async (route) => {
    membershipRequested = true
    await membershipGate
    await route.continue()
  })
  await page.reload()
  await expect.poll(() => membershipRequested).toBe(true)

  await expect(expand).toBeVisible({ timeout: 15_000 })
  await expect(timeline.getByText("Alpha point 1")).toBeVisible()
  await expect
    .poll(() => page.evaluate(() => (window as unknown as { __runFoldFrames: number[] }).__runFoldFrames.length))
    .toBeGreaterThan(3)
  const frames = await page.evaluate(() => (window as unknown as { __runFoldFrames: number[] }).__runFoldFrames)
  expect({ sampled: frames.length > 0, maxHiddenRowsPainted: Math.max(0, ...frames) }).toEqual({
    sampled: true,
    maxHiddenRowsPainted: 0,
  })

  releaseMembership()
  await page.unrouteAll({ behavior: "wait" })
  await page.route("**/api/**", (route) => route.abort("internetdisconnected"))
  await page.reload()
  await expect(expand).toBeVisible({ timeout: 15_000 })
  await expect
    .poll(() => page.evaluate(() => (window as unknown as { __runFoldFrames: number[] }).__runFoldFrames.length))
    .toBeGreaterThan(3)
  const offlineFrames = await page.evaluate(() => (window as unknown as { __runFoldFrames: number[] }).__runFoldFrames)
  expect({ sampled: offlineFrames.length > 0, maxHiddenRowsPainted: Math.max(0, ...offlineFrames) }).toEqual({
    sampled: true,
    maxHiddenRowsPainted: 0,
  })
  await page.unroute("**/api/**")

  await expand.click()
  await expect(timeline.getByText("Charlie point 5")).toBeVisible()
  await expect(collapse).toHaveCount(1)
  await expect(page.locator("[data-message-id]:focus")).toContainText("Bravo point 1")
})
