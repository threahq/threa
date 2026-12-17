import { test, expect, type Page } from "@playwright/test"
import { loginAndCreateWorkspace, createChannel, sendApiOk, generateTestId, waitForScrollIdle } from "./helpers"

test.describe.configure({ timeout: 120_000 })

const MESSAGE = "Tail stability probe"
const AT_BOTTOM_PX = 8

interface Sample {
  elapsedMs: number
  distance: number
  sentRowMounted: boolean
}

async function seedMessages(page: Page, workspaceId: string, streamId: string, count: number): Promise<void> {
  for (let start = 1; start <= count; start += 5) {
    const end = Math.min(start + 4, count)
    await Promise.all(
      Array.from({ length: end - start + 1 }, (_, i) => start + i).map((i) => {
        const data = {
          streamId,
          content: `seed msg-${String(i).padStart(3, "0")} some filler text here`,
          clientMessageId: crypto.randomUUID(),
        }
        return sendApiOk(() => page.request.post(`/api/workspaces/${workspaceId}/messages`, { data }), `seed ${i}`)
      })
    )
  }
}

function startSampler(page: Page, durationMs: number, message: string): Promise<void> {
  return page.evaluate(
    ({ duration, message }) => {
      const out: Sample[] = []
      ;(window as unknown as { __tailSamples: Sample[] }).__tailSamples = out
      const start = performance.now()
      const tick = () => {
        const el = document.querySelector("[data-suppress-pull-refresh]")
        if (el instanceof HTMLElement) {
          const rows = el.querySelectorAll(".message-item")
          const last = rows[rows.length - 1]
          out.push({
            elapsedMs: Math.round(performance.now() - start),
            distance: Math.round(el.scrollHeight - el.scrollTop - el.clientHeight),
            sentRowMounted: last?.textContent?.includes(message) ?? false,
          })
        }
        if (performance.now() - start < duration) requestAnimationFrame(tick)
      }
      requestAnimationFrame(tick)
    },
    { duration: durationMs, message }
  )
}

test("sending a message never displaces the settled tail", async ({ page }) => {
  await loginAndCreateWorkspace(page)
  await createChannel(page, `tail-${generateTestId()}`, { switchToAll: false })
  const workspaceId = page.url().match(/\/w\/([^/]+)/)![1]
  const streamId = page.url().match(/\/s\/([^/?]+)/)![1]
  await seedMessages(page, workspaceId, streamId, 40)

  await page.reload()
  await expect(page.getByRole("main").getByText("seed msg-040")).toBeVisible({ timeout: 30000 })
  await expect(page.getByTestId("settle-mask")).toHaveCount(0, { timeout: 30000 })
  await expect
    .poll(
      () =>
        page.evaluate(() => {
          const el = document.querySelector("[data-suppress-pull-refresh]")
          return el instanceof HTMLElement ? Math.round(el.scrollHeight - el.scrollTop - el.clientHeight) : -1
        }),
      { timeout: 20000, message: "the initial timeline should settle at the tail" }
    )
    .toBeLessThanOrEqual(AT_BOTTOM_PX)
  await waitForScrollIdle(page, "[data-suppress-pull-refresh]")

  const editor = page.locator("[contenteditable='true']").first()
  await editor.click()
  await editor.pressSequentially(MESSAGE)
  await expect(editor).toContainText(MESSAGE, { timeout: 10000 })

  await startSampler(page, 6000, MESSAGE)
  await page.getByRole("button", { name: "Send", exact: true }).first().click()
  await expect
    .poll(
      () =>
        page.evaluate(() => {
          const samples = (window as unknown as { __tailSamples?: Sample[] }).__tailSamples ?? []
          return samples.at(-1)?.elapsedMs ?? 0
        }),
      { timeout: 20000, message: "the tail sampler should cover the post-send window" }
    )
    .toBeGreaterThanOrEqual(5_500)

  const samples: Sample[] = await page.evaluate(
    () => (window as unknown as { __tailSamples: Sample[] }).__tailSamples ?? []
  )
  expect(samples.at(-1)?.elapsedMs, "sampler stopped before the post-echo window").toBeGreaterThanOrEqual(5_500)

  const settledIdx = samples.findIndex((s) => s.sentRowMounted && s.distance <= AT_BOTTOM_PX)
  expect(settledIdx, `never settled: ${JSON.stringify(samples.slice(-5))}`).toBeGreaterThanOrEqual(0)

  const settled = samples.slice(settledIdx)
  const held = settled.filter((s, i) => i > 0 && s.distance > AT_BOTTOM_PX && settled[i - 1].distance > AT_BOTTOM_PX)
  expect(held, `tail left the bottom after settling: ${JSON.stringify(held.slice(0, 10))}`).toHaveLength(0)
})
