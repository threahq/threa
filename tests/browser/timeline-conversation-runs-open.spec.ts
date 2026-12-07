import { test, expect, type Browser, type Page } from "@playwright/test"
import { createChannel, expectApiOk, loginAndCreateWorkspace } from "./helpers"

/**
 * A same-author run splits where the conversation changes. The first painted
 * frame of a stream open must already carry that split: a run that paints
 * under one header and then breaks into several when the conversations list
 * lands moves every row below it.
 *
 * Three messages by one author, each in its own conversation (the stub
 * boundary extractor gives every channel message its own). The conversations
 * request is held back so it lands after the events, and a sampler records
 * every row's header state on every painted frame from the moment the
 * timeline shows content: no row may change after first paint.
 */

test.describe.configure({ timeout: 180_000 })

// On a cold load the list request starts about when the events are ready
// (both wait for the bootstraps to land locally; the slower stream bootstrap
// keeps that order in dev and prod builds). Its answer then lands half a
// second after the events: late enough that painting the events alone shows
// the regroup, inside the second the first paint may wait for it.
const BOOTSTRAP_DELAY_MS = 1_000
const CONVERSATIONS_DELAY_MS = 700

type Frames = Array<Record<string, boolean>>

/** Runs in the page from document start. Serialised with `toString()`, so no outer references. */
function installRunSampler(): void {
  const frames: Array<Record<string, boolean>> = []
  ;(window as unknown as { __runFrames: typeof frames }).__runFrames = frames
  const visible = (element: Element) => element.checkVisibility({ visibilityProperty: true, opacityProperty: true })
  // Hidden content (under a loading cover, or not yet revealed) lets the hit
  // test fall through, so only rows a reader can see count.
  const onTop = (row: Element) => {
    const box = row.getBoundingClientRect()
    const hit = document.elementFromPoint(box.left + box.width / 2, box.top + Math.min(box.height / 2, 12))
    return !!hit && row.contains(hit)
  }
  const sample = () => {
    const timeline = document.querySelector('[data-testid="stream-timeline"]')
    const pane = timeline?.closest("[data-panel-tab]") ?? document.body
    if (timeline && visible(timeline) && !pane.querySelector('[data-testid="settle-mask"], .animate-pulse')) {
      const rows = [...timeline.querySelectorAll("[data-message-id]")].filter(visible)
      if (rows.length > 0 && rows.every(onTop)) {
        const frame: Record<string, boolean> = {}
        for (const row of rows) {
          frame[row.getAttribute("data-message-id")!] = row.getAttribute("data-group-continuation") === "true"
        }
        const last = frames.at(-1)
        if (!last || JSON.stringify(last) !== JSON.stringify(frame)) frames.push(frame)
      }
    }
    requestAnimationFrame(sample)
  }
  requestAnimationFrame(sample)
}

const SAMPLER_SOURCE = `${installRunSampler.toString()}\ninstallRunSampler()`

async function delay(page: Page, path: RegExp, ms: number): Promise<void> {
  await page.route(path, async (route) => {
    await new Promise((resolve) => setTimeout(resolve, ms))
    await route.continue().catch(() => {})
  })
}

async function prepare(page: Page): Promise<Page> {
  await page.addInitScript({ content: SAMPLER_SOURCE })
  await delay(page, /\/api\/workspaces\/[^/]+\/streams\/[^/]+\/bootstrap(\?|$)/, BOOTSTRAP_DELAY_MS)
  await delay(page, /\/api\/workspaces\/[^/]+\/streams\/[^/]+\/conversations(\?|$)/, CONVERSATIONS_DELAY_MS)
  return page
}

async function resetFrames(page: Page): Promise<void> {
  await page.evaluate(() => {
    ;(window as unknown as { __runFrames: unknown[] }).__runFrames.length = 0
  })
}

async function post(page: Page, workspaceId: string, streamId: string, content: string): Promise<string> {
  const response = await page.request.post(`/api/workspaces/${workspaceId}/messages`, { data: { streamId, content } })
  await expectApiOk(response, `post ${content}`)
  return ((await response.json()) as { message: { id: string } }).message.id
}

async function seed(page: Page) {
  const { testId } = await loginAndCreateWorkspace(page, "conv-runs-open")
  const otherName = `runs-other-${testId}`
  const runName = `runs-${testId}`
  await createChannel(page, otherName)
  const workspaceId = page.url().match(/\/w\/([^/]+)/)![1]
  const otherId = page.url().match(/\/s\/([^/?]+)/)![1]
  await post(page, workspaceId, otherId, "a message in the other channel")
  await createChannel(page, runName)
  const streamId = page.url().match(/\/s\/([^/?]+)/)![1]

  const messageIds: string[] = []
  for (const label of ["first topic", "second topic", "third topic"]) {
    messageIds.push(await post(page, workspaceId, streamId, `Something about the ${label}`))
  }

  // The extractor assigns conversations asynchronously; the run is only
  // split once each message sits in a conversation of its own.
  await expect
    .poll(
      async () => {
        const response = await page.request.get(`/api/workspaces/${workspaceId}/streams/${streamId}/conversations`)
        const { conversations } = (await response.json()) as {
          conversations: Array<{ id: string; messageIds: string[]; settlingMessageIds: string[] }>
        }
        return messageIds.map((id) => {
          const home = conversations.find((conversation) => conversation.messageIds.includes(id))
          return home && !home.settlingMessageIds.includes(id) ? home.id : null
        })
      },
      { timeout: 30_000 }
    )
    .toEqual([expect.any(String), expect.any(String), expect.any(String)])

  // The warm reload must start from a saved copy of the settled list. The live
  // list can lag the API (a socket update racing a refetch), so load it fresh.
  await page.reload()
  const timeline = page.getByTestId("stream-timeline")
  await expect(timeline.getByText("Something about the third topic")).toBeVisible({ timeout: 20_000 })
  await expect(timeline.locator('[data-message-id][data-group-continuation="true"]')).toHaveCount(0)
  return { workspaceId, streamId, otherId, runName, messageIds }
}

/** Opens the stream and waits until the held-back list is in and every row has painted, plus a beat for any regroup to paint. */
async function openAndSettle(
  page: Page,
  streamId: string,
  messageIds: string[],
  open: () => Promise<unknown>
): Promise<void> {
  const conversations = page.waitForResponse(
    (response) => new URL(response.url()).pathname.endsWith(`/streams/${streamId}/conversations`),
    { timeout: 30_000 }
  )
  await open()
  await conversations
  await expect
    .poll(
      () =>
        page.evaluate((ids) => {
          const last = (window as unknown as { __runFrames: Frames }).__runFrames.at(-1)
          return !!last && ids.every((id) => id in last)
        }, messageIds),
      { timeout: 20_000 }
    )
    .toBe(true)
  await page.waitForTimeout(500)
}

async function expectStableRuns(page: Page, messageIds: string[], path: string): Promise<void> {
  const sampled = await page.evaluate(() => (window as unknown as { __runFrames: Frames }).__runFrames)
  const frames = sampled.filter((frame) => messageIds.some((id) => id in frame))
  const headers = frames.map((frame) => messageIds.map((id) => (id in frame ? !frame[id] : null)))
  // Each message is its own conversation, so every row heads its own run, from
  // the first frame with content to the last.
  expect(headers.at(-1), `${path}: settled runs`).toEqual([true, true, true])
  expect.soft(headers, `${path}: header per row, per painted frame`).toEqual(headers.map(() => [true, true, true]))
}

async function freshPage(browser: Browser, page: Page): Promise<Page> {
  const context = await browser.newContext({
    storageState: await page.context().storageState(),
    viewport: page.viewportSize(),
  })
  return context.newPage()
}

test("should paint conversation-split author runs in the first frame of every stream open", async ({
  page,
  browser,
}) => {
  const { workspaceId, streamId, otherId, runName, messageIds } = await seed(page)
  const origin = new URL(page.url()).origin
  const streamUrl = `${origin}/w/${workspaceId}/s/${streamId}`

  await test.step("cold load on a new device", async () => {
    const cold = await prepare(await freshPage(browser, page))
    await openAndSettle(cold, streamId, messageIds, () => cold.goto(streamUrl, { waitUntil: "commit" }))
    await expectStableRuns(cold, messageIds, "cold load")
    await cold.context().close()
  })

  await prepare(page)

  await test.step("warm reload", async () => {
    await openAndSettle(page, streamId, messageIds, () => page.goto(streamUrl, { waitUntil: "commit" }))
    await expectStableRuns(page, messageIds, "warm reload")
  })

  await test.step("in-app switch", async () => {
    await page.goto(`${origin}/w/${workspaceId}/s/${otherId}`)
    await expect(page.getByTestId("stream-timeline").getByText("a message in the other channel")).toBeVisible({
      timeout: 20_000,
    })
    await resetFrames(page)
    await openAndSettle(page, streamId, messageIds, () => page.getByRole("link", { name: `#${runName}` }).click())
    await expectStableRuns(page, messageIds, "in-app switch")
  })

  await test.step("deep link", async () => {
    await openAndSettle(page, streamId, messageIds, () =>
      page.goto(`${streamUrl}?m=${messageIds[1]}`, { waitUntil: "commit" })
    )
    await expectStableRuns(page, messageIds, "deep link")
  })
})
