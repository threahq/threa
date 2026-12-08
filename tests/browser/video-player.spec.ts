import { test, expect, type Page, type Response } from "@playwright/test"
import { fileURLToPath } from "url"
import { loginAndCreateWorkspace, createChannelViaApi, workspaceIdFromUrl } from "./helpers"

/**
 * The gallery's own video controls in a real browser: hit-testing against the
 * dialog's overlays, media seeking, pointer capture on the scrub bar and touch
 * gestures are all things jsdom's inert media element can't answer. Fixtures
 * are synthetic VP9 WebM (bundled Chromium has no H.264): 45s, a keyframe
 * every second, portrait 480x854 (taller than the desktop dialog) and landscape
 * 854x480. With ffmpeg on PATH the backend builds a storyboard sprite and the
 * bubble shows its tiles; without it (CI) the bubble decodes frames itself.
 */

test.describe.configure({ timeout: 150_000 })

const PORTRAIT = "video-portrait.webm"
const LANDSCAPE = "video-landscape.webm"
const fixture = (name: string) => fileURLToPath(new URL(`./fixtures/${name}`, import.meta.url))

const player = (page: Page) => page.locator("[data-media-player]")

const pathOf = (response: Response) => new URL(response.url()).pathname

page.waitForResponse(
  async (r) =>
    r.request().method() === "POST" &&
    /\/attachments\/[^/]+\/storyboard$/.test(pathOf(r)) &&
    (await r.json().catch(() => null))?.status === "ready",
  { timeout: 120_000 }
)

page.waitForResponse(
  (r) => {
    for (let req: ReturnType<Response["request"]> | null = r.request(); req; req = req.redirectedFrom()) {
      if (/\/storyboard\/sprite$/.test(new URL(req.url()).pathname)) return r.status() < 300 || r.status() >= 400
    }
    return false
  },
  { timeout: 120_000 }
)

interface VideoState {
  time: number
  duration: number
  paused: boolean
  rate: number
  src: string
}

const videoState = (page: Page) =>
  page.evaluate((): VideoState => {
    const v = document.querySelector<HTMLVideoElement>("[data-media-player] video")
    if (!v) throw new Error("no player video")
    return { time: v.currentTime, duration: v.duration, paused: v.paused, rate: v.playbackRate, src: v.currentSrc }
  })

async function seedVideos(page: Page, prefix: string): Promise<{ workspaceId: string; streamId: string }> {
  const { testId } = await loginAndCreateWorkspace(page, prefix)
  const workspaceId = workspaceIdFromUrl(page)
  const streamId = await createChannelViaApi(page, workspaceId, `${prefix}-${testId}`, "public")
  await page.goto(`/w/${workspaceId}/s/${streamId}`)
  const root = page.locator("[data-message-composer-root]").first()
  await expect(root).toBeVisible({ timeout: 20_000 })
  await root.locator('input[type="file"][multiple]').setInputFiles([fixture(PORTRAIT), fixture(LANDSCAPE)])
  const send = root.getByRole("button", { name: "Send", exact: true })
  await expect(send).toBeEnabled({ timeout: 30_000 })
  await send.click()
  // Both attachments must be on screen before a gallery opens: the position label
  // ("1 / 2") only exists for a multi-item gallery, so a one-item open never grows it.
  await expect(page.getByRole("button", { name: PORTRAIT, exact: true })).toBeVisible({ timeout: 30_000 })
  await expect(page.getByRole("button", { name: LANDSCAPE, exact: true })).toBeVisible({ timeout: 30_000 })
  return { workspaceId, streamId }
}

async function openVideo(page: Page, filename: string, tap = false): Promise<void> {
  const tile = page.getByRole("button", { name: filename, exact: true })
  // A tile that is still settling ignores the click; an open gallery covers the tile.
  await expect(async () => {
    if (!(await player(page).isVisible())) {
      if (tap) await tile.tap({ timeout: 2_000 })
      else await tile.click({ timeout: 2_000 })
    }
    await expect(player(page)).toBeVisible({ timeout: 5_000 })
  }).toPass({ timeout: 30_000 })
  await expect.poll(async () => (await videoState(page)).duration, { timeout: 15_000 }).toBeGreaterThan(40)
}

async function box(page: Page, selector: string) {
  const b = await page.locator(selector).first().boundingBox()
  if (!b) throw new Error(`no box for ${selector}`)
  return b
}

test.describe("Video player — desktop", () => {
  test.use({ viewport: { width: 1440, height: 900 } })

  test("portrait video: controls are hit-testable, click plays, drag scrubs live", async ({ page }) => {
    await seedVideos(page, "video-desk")
    await openVideo(page, PORTRAIT)

    const frame = await box(page, "[data-media-player] video")
    const strip = await box(page, "[data-media-chrome]")
    expect(frame, "the poster is drawn in the stage's box").toEqual(await box(page, "[data-media-stage]"))
    expect(frame.y + frame.height, "the controls sit under the frame, not over it").toBeLessThanOrEqual(strip.y)

    const hit = await page.evaluate(() => {
      const owner = (selector: string, owns: string) => {
        const el = document.querySelector(selector)!
        const r = el.getBoundingClientRect()
        return !!document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)?.closest(owns)
      }
      return {
        centerPlay: owner("[data-media-stage] > button", "[data-media-stage] > button"),
        scrub: owner("[data-media-scrub]", "[data-media-scrub]"),
        chromeButtons: [...document.querySelectorAll("[data-media-chrome] button")].every((b) => {
          const r = b.getBoundingClientRect()
          return document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)?.closest("button") === b
        }),
      }
    })
    expect(hit).toEqual({ centerPlay: true, scrub: true, chromeButtons: true })

    await page.locator("[data-media-stage] > button").click()
    await expect.poll(async () => (await videoState(page)).paused).toBe(false)
    await expect.poll(async () => (await videoState(page)).time).toBeGreaterThan(0.5)
    expect(await box(page, "[data-media-player] video"), "the playing video keeps the poster's box").toEqual(frame)

    const bar = await box(page, "[data-media-scrub]")
    const y = bar.y + bar.height / 2
    await page.mouse.move(bar.x + bar.width * 0.2, y)
    await page.mouse.down()
    await page.mouse.move(bar.x + bar.width * 0.6, y, { steps: 10 })
    const { duration } = await videoState(page)
    await expect
      .poll(
        async () => {
          const s = await videoState(page)
          return s.paused && Math.abs(s.time - duration * 0.6) < 1.5
        },
        { message: "while held, the main video shows the frame under the thumb" }
      )
      .toBe(true)
    await page.mouse.move(bar.x + bar.width * 0.3, y, { steps: 10 })
    await expect.poll(async () => Math.abs((await videoState(page)).time - duration * 0.3) < 1.5).toBe(true)
    await page.mouse.up()
    await expect.poll(async () => (await videoState(page)).paused, { message: "release resumes" }).toBe(false)

    // The drag left focus on the seek thumb; the player's keys still answer from there.
    await page.keyboard.press("Space")
    await expect.poll(async () => (await videoState(page)).paused).toBe(true)
    // Upload order decides which of the two videos is first.
    const position = page.getByRole("dialog").getByText(/^\d+ \/ \d+$/)
    const first = (await position.textContent()) === "1 / 2"
    await page.keyboard.press(first ? "ArrowDown" : "ArrowUp")
    await expect(position, "↑/↓ still change item").toHaveText(first ? "2 / 2" : "1 / 2")
  })
})
