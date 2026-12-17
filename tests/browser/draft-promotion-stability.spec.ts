import { test, expect, type Page } from "@playwright/test"
import { loginAndCreateWorkspace, createChannel, createScratchpadFromSidebar, generateTestId } from "./helpers"

test.describe.configure({ timeout: 120_000 })

const MESSAGE = "Promotion stability probe"

interface FrameSample {
  t: number
  path: string
  hasRow: boolean
  skeletons: number
  heading: string
  focused: boolean
}

function startSampler(page: Page): Promise<void> {
  return page.evaluate((message) => {
    const out: FrameSample[] = []
    ;(window as unknown as { __promotionSamples: FrameSample[] }).__promotionSamples = out
    const start = performance.now()
    const tick = () => {
      const t = Math.round(performance.now() - start)
      const region = document.querySelector('[data-testid="stream-timeline"]')
      const active = document.activeElement
      out.push({
        t,
        path: location.pathname,
        hasRow: region instanceof HTMLElement ? region.innerText.includes(message) : false,
        skeletons: region ? region.querySelectorAll(".animate-pulse").length : 0,
        heading: document.querySelector("h1")?.textContent?.trim() ?? "",
        focused: active instanceof HTMLElement && active.isContentEditable,
      })
      if (t < 20_000) requestAnimationFrame(tick)
    }
    requestAnimationFrame(tick)
  }, MESSAGE)
}

function readSamples(page: Page): Promise<FrameSample[]> {
  return page.evaluate(() => (window as unknown as { __promotionSamples: FrameSample[] }).__promotionSamples ?? [])
}

test("promoting a draft scratchpad never blanks or re-skeletons the timeline", async ({ page }) => {
  await loginAndCreateWorkspace(page)
  await createChannel(page, `promo-${generateTestId()}`, { switchToAll: false })
  await createScratchpadFromSidebar(page)
  await expect(page).toHaveURL(/\/s\/draft_/, { timeout: 10000 })

  const editor = page.locator("[contenteditable='true']").first()
  await editor.click()
  await editor.pressSequentially(MESSAGE)
  await expect(editor).toContainText(MESSAGE, { timeout: 10000 })

  await startSampler(page)
  await page.getByRole("button", { name: "Send", exact: true }).first().click()
  await expect(page).toHaveURL(/\/s\/stream_/, { timeout: 20000 })
  await expect
    .poll(
      async () => {
        const samples = await readSamples(page)
        const switchIdx = samples.findIndex((s) => /\/s\/stream_/.test(s.path))
        if (switchIdx < 0 || samples.length <= 20) return false
        return samples[samples.length - 1]!.t >= samples[switchIdx]!.t + 4000
      },
      { timeout: 20000, message: "the promotion sampler should cover the post-switch settle window" }
    )
    .toBe(true)

  const samples = await readSamples(page)
  expect(samples.length).toBeGreaterThan(20)

  const switchIdx = samples.findIndex((s) => /\/s\/stream_/.test(s.path))
  expect(switchIdx).toBeGreaterThanOrEqual(0)

  const firstRow = samples.findIndex((s) => s.hasRow)
  expect(firstRow).toBeGreaterThanOrEqual(0)
  expect(firstRow).toBeLessThan(switchIdx + 20)
  const blanks = samples.slice(firstRow).filter((s) => !s.hasRow)
  expect(blanks, `blank frames: ${JSON.stringify(blanks.slice(0, 10))}`).toHaveLength(0)

  const settleEnd = samples[switchIdx].t + 2000
  const settleWindow = samples.slice(firstRow).filter((s) => s.t <= settleEnd)
  expect(settleWindow.length).toBeGreaterThan(5)
  const skeletal = settleWindow.filter((s) => s.skeletons > 0)
  expect(skeletal, `skeleton frames: ${JSON.stringify(skeletal.slice(0, 10))}`).toHaveLength(0)

  const headings = [...new Set(settleWindow.map((s) => s.heading))]
  expect(headings, `headings: ${JSON.stringify(headings)}`).not.toContain("Untitled")

  await expect(editor).toBeFocused()
})
