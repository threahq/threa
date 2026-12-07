import { test, expect, type Page } from "@playwright/test"
import { loginAndCreateWorkspaceViaApi } from "./helpers"

const JUMBO_SWITCH_ID = "setting-jumbo-emoji-control"

/** Records the jumbo emoji switch's aria-checked on every frame it is painted. */
function recordSwitchFrames(switchId: string) {
  const w = window as unknown as { __switchFrames: string[] }
  w.__switchFrames = []
  const tick = () => {
    const value = document.getElementById(switchId)?.getAttribute("aria-checked")
    if (value != null) w.__switchFrames.push(value)
    requestAnimationFrame(tick)
  }
  requestAnimationFrame(tick)
}

async function paintedValues(page: Page) {
  await expect(page.getByRole("dialog").locator(`#${JUMBO_SWITCH_ID}`)).toHaveAttribute("aria-checked", "false", {
    timeout: 30_000,
  })
  await page.waitForTimeout(500)
  const frames = await page.evaluate(() => (window as unknown as { __switchFrames: string[] }).__switchFrames)
  return [...new Set(frames)]
}

test.describe("Settings first paint", () => {
  test("a saved preference is the first value its switch shows, on a fresh device, on reload and offline", async ({
    page,
  }) => {
    test.setTimeout(120_000)
    const { workspaceId } = await loginAndCreateWorkspaceViaApi(page, "settings-first-paint")
    const saved = await page.request.patch(`/api/workspaces/${workspaceId}/preferences`, {
      data: { jumboEmojiEnabled: false },
    })
    expect(saved.ok()).toBe(true)
    await page.addInitScript(recordSwitchFrames, JUMBO_SWITCH_ID)

    await page.goto(`/w/${workspaceId}?settings=messages`)
    expect(await paintedValues(page)).toEqual(["false"])

    await page.reload()
    expect(await paintedValues(page)).toEqual(["false"])

    // The dev server has no service worker to serve the shell offline, so the shell
    // loads and every data request fails: IndexedDB is the only source of preferences.
    await page.route(
      (url) => /^\/(api|socket\.io)\//.test(url.pathname),
      (route) => route.abort("internetdisconnected")
    )
    await page.reload()
    expect(await paintedValues(page), "offline reload").toEqual(["false"])
  })
})
