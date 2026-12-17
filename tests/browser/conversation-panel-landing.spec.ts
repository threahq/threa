import { test, expect, type Page } from "@playwright/test"
import { loginAndCreateWorkspace, createChannel, expectApiOk } from "./helpers"

test.describe.configure({ timeout: 120_000 })

const SCROLLER = "[data-suppress-pull-refresh]:has([data-message-id])"
const MESSAGE_COUNT = 40

const BODY_FILLER = Array.from(
  { length: 6 },
  (_, i) => `Filler line ${i + 1} — height so the window has something to leave behind.`
).join("\n\n")

interface Sample {
  t: number
  distanceFromBottom: number
  clientHeight: number
  masked: boolean
}

async function installFrameSampler(page: Page): Promise<void> {
  await page.addInitScript(
    ({ scroller }) => {
      const samples: Sample[] = []
      ;(window as unknown as { __panelFrames: Sample[] }).__panelFrames = samples
      const start = performance.now()
      const tick = () => {
        const t = performance.now() - start
        if (t > 20000) return
        const el = document.querySelector(scroller)
        if (el instanceof HTMLElement) {
          samples.push({
            t: Math.round(t),
            distanceFromBottom: Math.round(el.scrollHeight - el.scrollTop - el.clientHeight),
            clientHeight: el.clientHeight,
            masked: !!document.querySelector('[data-testid="settle-mask"]'),
          })
        }
        requestAnimationFrame(tick)
      }
      requestAnimationFrame(tick)
    },
    { scroller: SCROLLER }
  )
}

async function revealedFrames(page: Page): Promise<Sample[]> {
  const all = await page.evaluate(() => (window as unknown as { __panelFrames?: Sample[] }).__panelFrames ?? [])
  return all.filter((s) => !s.masked)
}

function extractIds(page: Page): { workspaceId: string; streamId: string } {
  const url = page.url()
  const workspaceMatch = url.match(/\/w\/([^/]+)/)
  const streamMatch = url.match(/\/s\/([^/?]+)/)
  if (!workspaceMatch || !streamMatch) throw new Error(`Could not extract IDs from URL: ${url}`)
  return { workspaceId: workspaceMatch[1], streamId: streamMatch[1] }
}

function label(prefix: string, num: number): string {
  return `${prefix} msg-${String(num).padStart(3, "0")}`
}

function rowByNum(page: Page, prefix: string, num: number) {
  return page
    .locator(`${SCROLLER} [data-message-id]`)
    .filter({ hasText: label(prefix, num) })
    .first()
}

async function seedConversation(page: Page, workspaceId: string, streamId: string, count: number, prefix: string) {
  const post = async (num: number, conversation: Record<string, string>) => {
    const res = await page.request.post(`/api/workspaces/${workspaceId}/messages`, {
      data: { streamId, content: `${label(prefix, num)}\n\n${BODY_FILLER}`, conversation },
    })
    await expectApiOk(res, `Send message ${num}`)
    return (await res.json()) as { message: { id: string }; conversationId?: string }
  }

  const opening = await post(1, { intent: "new" })
  const conversationId = opening.conversationId
  if (!conversationId) throw new Error("message create did not return a conversation id for intent:new")

  const messageIds: Record<number, string> = { 1: opening.message.id }
  for (let num = 2; num <= count; num++) {
    messageIds[num] = (await post(num, { intent: "existing", conversationId })).message.id
  }
  return { conversationId, messageIds }
}

async function setUpConversation(page: Page) {
  const { testId } = await loginAndCreateWorkspace(page, "panel-landing")
  await createChannel(page, `panel-landing-${testId}`)
  await page.setViewportSize({ width: 1024, height: 420 })
  const { workspaceId, streamId } = extractIds(page)
  const prefix = `[${testId}]`
  const seeded = await seedConversation(page, workspaceId, streamId, MESSAGE_COUNT, prefix)
  return { workspaceId, prefix, ...seeded }
}

test.describe("Conversation panel landing", () => {
  test("a ?m= deep link lands on that message — never a tail flash first", async ({ page }) => {
    const { workspaceId, prefix, conversationId, messageIds } = await setUpConversation(page)
    const targetNum = 6
    const target = messageIds[targetNum]

    await installFrameSampler(page)
    await page.goto(`/w/${workspaceId}/board?panel=conv:${conversationId}&m=${target}`)

    const targetRow = rowByNum(page, prefix, targetNum)
    await expect(targetRow).toBeVisible({ timeout: 30000 })

    const scroller = page.locator(SCROLLER)
    const scrollerBox = await scroller.boundingBox()
    expect(scrollerBox).not.toBeNull()

    await expect
      .poll(
        async () => {
          const box = await targetRow.boundingBox()
          if (!box) return -9999
          return Math.round(box.y - scrollerBox!.y)
        },
        { timeout: 15000, message: "deep-linked message should be in the panel viewport" }
      )
      .toBeGreaterThanOrEqual(-4)
    const targetBox = (await targetRow.boundingBox())!
    expect(targetBox.y, "deep-linked message should be above the viewport bottom").toBeLessThan(
      scrollerBox!.y + scrollerBox!.height
    )

    const distance = await page.evaluate((sel) => {
      const el = document.querySelector(sel)
      return el instanceof HTMLElement ? el.scrollHeight - el.scrollTop - el.clientHeight : -1
    }, SCROLLER)
    expect(distance, "deep link should not park at the tail").toBeGreaterThan(400)

    const posA = (await targetRow.boundingBox())!.y
    await expect
      .poll(
        async () => {
          const revealed = await revealedFrames(page)
          if (revealed.length === 0) return -1
          return revealed[revealed.length - 1]!.t - revealed[0]!.t
        },
        { timeout: 10000, message: "the panel sampler should cover one second after reveal" }
      )
      .toBeGreaterThanOrEqual(1000)
    const posB = (await targetRow.boundingBox())!.y
    expect(Math.abs(posB - posA)).toBeLessThanOrEqual(3)

    const frames = await revealedFrames(page)
    expect(frames.length, "sampler should have seen revealed frames").toBeGreaterThan(0)
    const atTail = frames.filter((s) => s.distanceFromBottom <= 8)
    expect(atTail, `revealed frames at the tail: ${JSON.stringify(atTail.slice(0, 10))}`).toHaveLength(0)
  })
})
