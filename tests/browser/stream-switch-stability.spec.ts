import { test, expect, type Page } from "@playwright/test"
import {
  loginAndCreateWorkspace,
  loginAndCreateWorkspaceViaApi,
  createChannel,
  createChannelViaApi,
  expectApiOk,
  openChannel,
} from "./helpers"

test.describe.configure({ timeout: 180_000 })

const TEST_PNG = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52, 0x00, 0x00, 0x00,
  0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x02, 0x00, 0x00, 0x00, 0x90, 0x77, 0x53, 0xde, 0x00, 0x00, 0x00, 0x0c, 0x49,
  0x44, 0x41, 0x54, 0x08, 0xd7, 0x63, 0xf8, 0xcf, 0xc0, 0x00, 0x00, 0x00, 0x03, 0x00, 0x01, 0x00, 0x05, 0xfe, 0xd4,
  0xef, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82,
])

async function seedMessages(
  page: Page,
  workspaceId: string,
  streamId: string,
  count: number,
  prefix: string,
  startAt = 1
): Promise<void> {
  const BATCH_SIZE = 5
  for (let start = startAt; start < startAt + count; start += BATCH_SIZE) {
    const end = Math.min(start + BATCH_SIZE - 1, startAt + count - 1)
    const promises: Promise<void>[] = []
    for (let i = start; i <= end; i++) {
      promises.push(
        page.request
          .post(`/api/workspaces/${workspaceId}/messages`, {
            data: { streamId, content: `${prefix} msg-${String(i).padStart(3, "0")}` },
          })
          .then((r) => expectApiOk(r, `Send message ${i}`))
      )
    }
    await Promise.all(promises)
  }
}

function extractIds(page: Page): { workspaceId: string; streamId: string } {
  const url = page.url()
  const workspaceMatch = url.match(/\/w\/([^/]+)/)
  const streamMatch = url.match(/\/s\/([^/?]+)/)
  if (!workspaceMatch || !streamMatch) throw new Error(`Could not extract IDs from URL: ${url}`)
  return { workspaceId: workspaceMatch[1], streamId: streamMatch[1] }
}

async function sendImageMessage(page: Page): Promise<void> {
  const editor = page.locator("[contenteditable='true']").first()
  await editor.click()
  await page.evaluate(async (imageData) => {
    const editorEl = document.querySelector("[contenteditable='true']")
    if (!editorEl) throw new Error("Editor not found")
    const blob = new Blob([new Uint8Array(imageData)], { type: "image/png" })
    const file = new File([blob], "photo.png", { type: "image/png" })
    const dataTransfer = new DataTransfer()
    dataTransfer.items.add(file)
    editorEl.dispatchEvent(
      new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData: dataTransfer })
    )
  }, Array.from(TEST_PNG))
  await expect(editor.locator("span[data-type='attachment-reference']")).toBeVisible({ timeout: 10000 })
  await page.getByRole("button", { name: "Send", exact: true }).first().click()
  await expect(editor.locator("span[data-type='attachment-reference']")).toHaveCount(0, { timeout: 15000 })
}

async function waitForConversationsSettled(
  page: Page,
  workspaceId: string,
  streamId: string,
  messageCount: number
): Promise<void> {
  await expect
    .poll(
      async () => {
        const response = await page.request.get(
          `/api/workspaces/${workspaceId}/streams/${streamId}/conversations?limit=100`
        )
        await expectApiOk(response, "List conversations")
        const { conversations } = (await response.json()) as {
          conversations: Array<{ messageIds: string[]; settlingMessageIds: string[] }>
        }
        return {
          assigned: new Set(conversations.flatMap((c) => c.messageIds)).size,
          settling: conversations.flatMap((c) => c.settlingMessageIds).length,
        }
      },
      { timeout: 90_000, message: "boundary extraction should settle every seeded message" }
    )
    .toEqual({ assigned: messageCount, settling: 0 })
}

interface FrameSample {
  t: number
  maskUp: boolean
  rows: number
  scrollTop: number
  scrollHeight: number
  clientHeight: number
  onScreen: Record<string, number>
}

function sampleFrames(): void {
  const out: FrameSample[] = []
  ;(window as unknown as { __stabilitySamples: FrameSample[] }).__stabilitySamples = out
  ;(window as unknown as { __stabilitySamplerStartedIn: DocumentReadyState }).__stabilitySamplerStartedIn =
    document.readyState
  const start = performance.now()
  const tick = () => {
    const el = document.querySelector("[data-suppress-pull-refresh]")
    const t = Math.round(performance.now() - start)
    if (el instanceof HTMLElement) {
      const viewport = el.getBoundingClientRect()
      const rows = el.querySelectorAll(".message-item")
      const onScreen: Record<string, number> = {}
      for (const row of rows) {
        const id = row.closest("[data-event-id]")?.getAttribute("data-event-id")
        const rect = row.getBoundingClientRect()
        if (id && rect.bottom > viewport.top && rect.top < viewport.bottom) {
          onScreen[id] = Math.round(rect.top - viewport.top)
        }
      }
      out.push({
        t,
        maskUp: !!document.querySelector('[data-testid="settle-mask"]'),
        rows: rows.length,
        scrollTop: Math.round(el.scrollTop),
        scrollHeight: el.scrollHeight,
        clientHeight: el.clientHeight,
        onScreen,
      })
    } else {
      out.push({ t, maskUp: false, rows: 0, scrollTop: 0, scrollHeight: 0, clientHeight: 0, onScreen: {} })
    }
    if (t < 30_000) requestAnimationFrame(tick)
  }
  requestAnimationFrame(tick)
}

function startSampler(page: Page): Promise<void> {
  return page.evaluate(sampleFrames)
}

function samplerStartedIn(page: Page): Promise<DocumentReadyState | undefined> {
  return page.evaluate(
    () => (window as unknown as { __stabilitySamplerStartedIn?: DocumentReadyState }).__stabilitySamplerStartedIn
  )
}

function readSamples(page: Page): Promise<FrameSample[]> {
  return page.evaluate(() => (window as unknown as { __stabilitySamples?: FrameSample[] }).__stabilitySamples ?? [])
}

function rowsSlidDown(samples: FrameSample[]): Array<{ sample: FrameSample; why: string }> {
  const highestTop = new Map<string, number>()
  const violations: Array<{ sample: FrameSample; why: string }> = []
  for (const s of samples) {
    for (const [id, top] of Object.entries(s.onScreen)) {
      const highest = highestTop.get(id) ?? top
      if (top > highest + 2) violations.push({ sample: s, why: `row ${id} slid down from ${highest}px to ${top}px` })
      highestTop.set(id, Math.min(highest, top))
    }
  }
  return violations
}

async function expectStablePostReveal(page: Page, holdMs: number, label: string): Promise<void> {
  await expect
    .poll(
      async () => {
        const samples = await readSamples(page)
        const revealIdx = samples.findIndex((s) => s.rows > 0 && !s.maskUp)
        if (revealIdx < 0) return "no-reveal"
        const last = samples[samples.length - 1]
        return last.t - samples[revealIdx].t >= holdMs ? "ready" : "waiting"
      },
      { timeout: 25000, message: `${label}: should reveal and accumulate ${holdMs}ms of post-reveal samples` }
    )
    .toBe("ready")

  const samples = await readSamples(page)
  const revealIdx = samples.findIndex((s) => s.rows > 0 && !s.maskUp)
  const settled = samples.slice(revealIdx + 2).filter((s) => s.t <= samples[revealIdx].t + holdMs)
  const base = settled[0]
  const baseDist = base.scrollHeight - base.scrollTop - base.clientHeight
  const violations = rowsSlidDown(settled)
  for (const s of settled) {
    const dist = s.scrollHeight - s.scrollTop - s.clientHeight
    if (dist > baseDist + 2) violations.push({ sample: s, why: `drifted off the bottom (base dist ${baseDist})` })
  }
  expect(
    violations.slice(0, 6),
    `${label}: timeline reflowed after reveal (base ${JSON.stringify(base)}; reveal at ${samples[revealIdx].t}ms)`
  ).toEqual([])
}

test.describe("Stream switch stability", () => {
  test("sidebar switch reveals once and holds still — no post-reveal reflow", async ({ page }) => {
    const result = await loginAndCreateWorkspace(page, "switch-stability")
    const testId = result.testId
    const prefix = `[${testId}]`

    await createChannel(page, `flick-${testId}`)
    const { workspaceId, streamId: targetStreamId } = extractIds(page)
    await sendImageMessage(page)
    await seedMessages(page, workspaceId, targetStreamId, 25, prefix, 1)
    await page.request
      .post(`/api/workspaces/${workspaceId}/messages`, {
        data: { streamId: targetStreamId, content: `${prefix} see https://github.com/threahq/threa/pull/1873` },
      })
      .then((r) => expectApiOk(r, "Send link message"))
    await seedMessages(page, workspaceId, targetStreamId, 4, prefix, 27)
    await expect(
      page
        .getByRole("main")
        .locator(".message-item")
        .filter({ hasText: `${prefix} msg-030` })
    ).toBeVisible({ timeout: 20000 })
    await waitForConversationsSettled(page, workspaceId, targetStreamId, 31)

    await createChannel(page, `other-${testId}`)
    await expect(page.getByRole("heading", { name: `#other-${testId}`, level: 1 })).toBeVisible({ timeout: 10000 })
    await page.setViewportSize({ width: 1024, height: 500 })

    await startSampler(page)
    await page.getByRole("link", { name: `#flick-${testId}` }).click()
    await expectStablePostReveal(page, 1500, "sidebar switch")
  })

  test("reload with dead og-images holds still — error'd preview thumbnails keep their footprint", async ({ page }) => {
    const result = await loginAndCreateWorkspace(page, "dead-og")
    const testId = result.testId
    const prefix = `[${testId}]`

    await createChannel(page, `dead-og-${testId}`)
    const { workspaceId, streamId } = extractIds(page)
    await seedMessages(page, workspaceId, streamId, 10, prefix, 1)
    await page.request
      .post(`/api/workspaces/${workspaceId}/messages`, {
        data: { streamId, content: `${prefix} see https://github.com/threahq/threa/pull/1873` },
      })
      .then((r) => expectApiOk(r, "Send link message"))
    await seedMessages(page, workspaceId, streamId, 5, prefix, 12)
    await expect(page.getByRole("main").locator(".message-item").filter({ hasText: "threahq/threa#1873" })).toBeVisible(
      {
        timeout: 20000,
      }
    )
    await waitForConversationsSettled(page, workspaceId, streamId, 16)

    await page.route(
      (url) => /githubassets\.com|githubusercontent\.com|github\.com\/.*\.(png|jpg|svg)/.test(url.href),
      (route) => route.abort()
    )

    await page.addInitScript(sampleFrames)

    await page.reload()
    expect(await samplerStartedIn(page), "dead og-image reload: the sampler must attach at document start").toBe(
      "loading"
    )
    await expectStablePostReveal(page, 1500, "dead og-image reload")
  })
  test("a regroup at the row cut by the viewport top holds the reader's rows still", async ({ page }) => {
    const { testId, workspaceId } = await loginAndCreateWorkspaceViaApi(page, "regroup-hold")
    const prefix = `[${testId}]`
    const streamId = await createChannelViaApi(page, workspaceId, `regroup-${testId}`, "public")
    const messageIds: string[] = []
    for (let i = 1; i <= 40; i++) {
      const response = await page.request.post(`/api/workspaces/${workspaceId}/messages`, {
        data: { streamId, content: `${prefix} msg-${String(i).padStart(3, "0")}` },
      })
      await expectApiOk(response, `Send message ${i}`)
      messageIds.push(((await response.json()) as { message: { id: string } }).message.id)
    }
    await waitForConversationsSettled(page, workspaceId, streamId, messageIds.length)

    const reassign = async (ids: string[], targetConversationId: string | null) =>
      expectApiOk(
        await page.request.post(`/api/workspaces/${workspaceId}/conversations/reassign-messages`, {
          data: { streamId, messageIds: ids, targetConversationId },
        }),
        "Reassign messages"
      )
    const listed = await page.request.get(`/api/workspaces/${workspaceId}/streams/${streamId}/conversations?limit=100`)
    await expectApiOk(listed, "List conversations")
    const { conversations } = (await listed.json()) as { conversations: Array<{ id: string; messageIds: string[] }> }
    const firstConversation = conversations.find((c) => c.messageIds.includes(messageIds[0]))
    expect(firstConversation, "the first message should have a conversation").toBeDefined()
    await reassign(messageIds.slice(1), firstConversation!.id)

    await page.setViewportSize({ width: 1024, height: 500 })
    await openChannel(page, workspaceId, streamId)
    await expect(page.getByTestId("settle-mask")).toHaveCount(0, { timeout: 20000 })
    const lastRow = page.locator(`[data-author-id][data-message-id="${messageIds[messageIds.length - 1]}"]`)
    await expect(lastRow).toHaveAttribute("data-group-continuation", "true", { timeout: 20000 })

    const scroller = page.locator("[data-suppress-pull-refresh]")
    const box = await scroller.boundingBox()
    await page.mouse.move(box!.x + box!.width / 2, box!.y + 24)
    const readPosition = () =>
      page.evaluate(
        () =>
          new Promise<{ cutRowId: string | null; distFromBottom: number }>((resolve) => {
            const el = document.querySelector("[data-suppress-pull-refresh]") as HTMLElement
            let last = el.scrollTop
            const tick = () => {
              if (el.scrollTop !== last) {
                last = el.scrollTop
                setTimeout(tick, 100)
                return
              }
              const top = el.getBoundingClientRect().top
              const cut = Array.from(el.querySelectorAll<HTMLElement>("[data-author-id][data-message-id]")).find(
                (row) => row.getBoundingClientRect().top < top - 8 && row.getBoundingClientRect().bottom > top + 8
              )
              resolve({
                cutRowId: cut?.dataset.messageId ?? null,
                distFromBottom: el.scrollHeight - el.scrollTop - el.clientHeight,
              })
            }
            setTimeout(tick, 100)
          })
      )
    let position: { cutRowId: string | null; distFromBottom: number } = { cutRowId: null, distFromBottom: 0 }
    await expect
      .poll(
        async () => {
          await page.mouse.wheel(0, position.distFromBottom < 250 ? -150 : -9)
          position = await readPosition()
          return position.distFromBottom >= 250 && position.cutRowId !== null && position.cutRowId !== messageIds[0]
        },
        { timeout: 20000, message: "should park mid-history with a message row cut by the viewport top" }
      )
      .toBe(true)
    const cutRowId = position.cutRowId!
    await expect
      .poll(
        async () => {
          const first = await readPosition()
          const second = await readPosition()
          return first.cutRowId === second.cutRowId && first.distFromBottom === second.distFromBottom
        },
        { timeout: 10000, message: "the parked history position should stop moving" }
      )
      .toBe(true)

    await startSampler(page)
    await reassign(messageIds.slice(messageIds.indexOf(cutRowId)), null)
    await expect(
      page.locator(`[data-author-id][data-message-id="${cutRowId}"]`),
      "the cut row should head a new run"
    ).not.toHaveAttribute("data-group-continuation", "true", { timeout: 15000 })
    const sampleCountAtChange = (await readSamples(page)).length
    await expect
      .poll(
        async () => {
          const samples = await readSamples(page)
          const after = samples.slice(sampleCountAtChange)
          return after.length > 0 ? after[after.length - 1]!.t - after[0]!.t : -1
        },
        { timeout: 15000, message: "the regroup sampler should cover one second after the regroup" }
      )
      .toBeGreaterThanOrEqual(1000)

    const samples = (await readSamples(page)).filter((s) => Object.keys(s.onScreen).length > 0)
    expect(rowsSlidDown(samples).slice(0, 6), `rows moved under the reader after regrouping ${cutRowId}`).toEqual([])
    const anchorId = await page
      .locator(`[data-author-id][data-message-id="${messageIds[messageIds.indexOf(cutRowId) + 1]}"]`)
      .evaluate((row) => row.closest("[data-event-id]")?.getAttribute("data-event-id") ?? null)
    const anchorTops = samples.map((s) => (anchorId ? s.onScreen[anchorId] : undefined))
    expect(anchorTops, `anchor row ${anchorId} should be on screen in every frame`).not.toContain(undefined)
    const tops = anchorTops as number[]
    expect(Math.max(...tops) - Math.min(...tops), `anchor row ${anchorId} moved`).toBeLessThanOrEqual(2)
  })
})
