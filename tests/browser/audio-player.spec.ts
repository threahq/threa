import { test, expect, type Locator, type Page, type Response } from "@playwright/test"
import { fileURLToPath } from "url"
import { loginAndCreateWorkspaceViaApi, createChannelViaApi } from "./helpers"

test.describe.configure({ timeout: 150_000 })

const TONE = "tone-12s.wav"
const TONE_SECONDS = 12
const fixture = fileURLToPath(new URL(`./fixtures/${TONE}`, import.meta.url))

const cards = (page: Page) => page.locator("[data-audio-player]").filter({ hasText: TONE })
const playButton = (card: Locator) => card.getByRole("button", { name: /^(Play|Pause)$/ })
const seekSlider = (card: Locator) => card.getByRole("slider", { name: "Seek" })
const scrubBar = (card: Locator) => card.locator("[data-media-scrub]")

async function position(card: Locator): Promise<number> {
  return Number(await seekSlider(card).getAttribute("aria-valuenow"))
}

const sessionState = (page: Page) =>
  page.evaluate(() => ({
    playbackState: navigator.mediaSession.playbackState,
    title: navigator.mediaSession.metadata?.title ?? null,
  }))

function recordContentResponses(page: Page): Response[] {
  const seen: Response[] = []
  page.on("response", (response) => {
    for (let request: ReturnType<Response["request"]> | null = response.request(); request;) {
      if (/\/attachments\/[^/]+\/content/.test(request.url())) {
        seen.push(response)
        return
      }
      request = request.redirectedFrom()
    }
  })
  return seen
}

async function openNewChannel(page: Page, prefix: string) {
  const { testId, workspaceId } = await loginAndCreateWorkspaceViaApi(page, prefix)
  const streamId = await createChannelViaApi(page, workspaceId, `${prefix}-${testId}`, "public")
  await page.goto(`/w/${workspaceId}/s/${streamId}`)
  await expect(page.locator("[data-message-composer-root]").first()).toBeVisible({ timeout: 60_000 })
  return { testId, workspaceId, streamId }
}

async function sendTone(page: Page): Promise<void> {
  const before = await cards(page).count()
  const root = page.locator("[data-message-composer-root]").first()
  await root.locator('input[type="file"][multiple]').setInputFiles([fixture])
  const send = root.getByRole("button", { name: "Send", exact: true })
  await expect(send).toBeEnabled({ timeout: 30_000 })
  await send.click()
  await expect(cards(page)).toHaveCount(before + 1, { timeout: 30_000 })
}

async function ready(card: Locator): Promise<void> {
  await expect(card.page().locator('[data-message-id^="temp_"]')).toHaveCount(0, { timeout: 30_000 })
  await expect(playButton(card), "processing holds the play button disabled").toBeEnabled({ timeout: 60_000 })
}

async function play(card: Locator): Promise<void> {
  await playButton(card).click()
  await expect(playButton(card)).toHaveAccessibleName("Pause")
}

async function clickBar(page: Page, card: Locator, fraction: number): Promise<void> {
  const bar = await scrubBar(card).boundingBox()
  if (!bar) throw new Error("no scrub bar box")
  await page.mouse.click(bar.x + bar.width * fraction, bar.y + bar.height / 2)
}

async function pickSpeed(page: Page, card: Locator, from: string, to: string): Promise<void> {
  await card.getByRole("button", { name: `Playback speed ${from}` }).click()
  await page.getByRole("menuitemradio", { name: to }).click()
  await expect(page.getByRole("menu")).toBeHidden()
  await expect(card.getByRole("button", { name: `Playback speed ${to}` })).toBeVisible()
}

async function advanceRate(page: Page, card: Locator, ms: number): Promise<number> {
  const t0 = await position(card)
  const started = Date.now()
  await page.waitForTimeout(ms)
  const t1 = await position(card)
  return (t1 - t0) / ((Date.now() - started) / 1000)
}

test.describe("Audio player — desktop", () => {
  test.use({ viewport: { width: 1440, height: 900 } })

  test("plays over Range requests, seeks, changes speed, downloads either file, and an idle click starts there", async ({
    page,
  }) => {
    const content = recordContentResponses(page)
    await openNewChannel(page, "audio-desk")
    await sendTone(page)
    const card = cards(page).first()
    await ready(card)

    await play(card)
    await expect.poll(() => position(card)).toBeGreaterThan(0.5)
    await expect(card.getByText(/^0:0[1-9] \/ 0:1[12]$/), "time text follows playback").toBeVisible()
    expect(await sessionState(page)).toEqual({ playbackState: "playing", title: TONE })
    expect(
      content.map((r) => r.status()),
      "the content request honors Range"
    ).toContain(206)

    await clickBar(page, card, 0.25)
    await expect.poll(() => position(card)).toBeGreaterThan(TONE_SECONDS * 0.25 - 0.5)
    expect(await position(card)).toBeLessThan(TONE_SECONDS * 0.25 + 1.5)

    await pickSpeed(page, card, "1×", "2×")
    await expect(playButton(card), "picking a speed doesn't pause").toHaveAccessibleName("Pause")
    expect(await advanceRate(page, card, 1_500), "2× advances twice as fast as the clock").toBeGreaterThan(1.6)

    await clickBar(page, card, 0.75)
    await expect.poll(() => position(card)).toBeGreaterThan(TONE_SECONDS * 0.75 - 0.5)
    await playButton(card).click()
    await expect(playButton(card)).toHaveAccessibleName("Play")
    await expect
      .poll(() => sessionState(page), "pausing hands the system media controls back")
      .toEqual({ playbackState: "none", title: null })
    const pausedAt = await position(card)
    expect(pausedAt, "the paused card keeps its place").toBeGreaterThan(TONE_SECONDS * 0.75 - 0.5)

    await play(card)
    await expect
      .poll(() => sessionState(page), "playing takes the system media controls back")
      .toEqual({ playbackState: "playing", title: TONE })
    await expect.poll(() => position(card), "play resumes where it paused").toBeGreaterThanOrEqual(pausedAt - 0.25)
    await playButton(card).click()
    await expect(playButton(card)).toHaveAccessibleName("Play")

    const downloadButton = card.getByRole("button", { name: `Download ${TONE}` })
    const offersBoth = (await downloadButton.getAttribute("aria-haspopup")) === "menu"
    const save = async (item?: string) => {
      const downloading = page.waitForEvent("download")
      await downloadButton.click()
      if (item) await page.getByRole("menuitem", { name: item }).click()
      return (await downloading).suggestedFilename()
    }
    expect(await save(offersBoth ? "Download original" : undefined), "the original is saved, not navigated to").toBe(
      TONE
    )
    if (offersBoth) {
      expect(await save("Download processed"), "the processed file is the normalized one").toBe(
        TONE.replace(/\.wav$/, ".m4a")
      )
    }

    await page.reload()
    const idle = cards(page).first()
    await ready(idle)
    await expect(playButton(idle)).toHaveAccessibleName("Play")
    const idleSeekable = (await scrubBar(idle).getAttribute("data-disabled")) === null
    if (idleSeekable) {
      await clickBar(page, idle, 0.5)
      await expect(playButton(idle), "an idle click starts playback").toHaveAccessibleName("Pause")
      await expect.poll(() => position(idle)).toBeGreaterThan(TONE_SECONDS * 0.5 - 0.5)
      expect(await position(idle)).toBeLessThan(TONE_SECONDS * 0.5 + 2.5)
      await expect(idle.getByRole("button", { name: "Playback speed 2×" }), "the speed choice persists").toBeVisible()
    } else {
      await expect(
        idle.getByText("0:00 / 0:00"),
        "without a known duration the idle card has nothing to seek"
      ).toBeVisible()
    }
  })
})
