import { test, expect, type Locator, type Page } from "@playwright/test"
import { createChannelViaApi, expectApiOk, joinWorkspace, loginAndCreateWorkspaceViaApi } from "./helpers"
import { FAKE_GITHUB_PACK, fakeGithubMovingPack } from "./fake-github"

/**
 * Emoji pack import end to end against a stand-in GitHub (`fake-github.ts`): the review grid is server state the
 * socket keeps live, and confirming announces the new emoji to the whole workspace.
 */

const PHONE = { width: 390, height: 844 }
const LOADING = '[data-slot="pending-emoji-image-loading"]'
const FILL_TIMEOUT = 20_000

async function openEmojiSettings(page: Page, workspaceId: string, streamId: string, search = "") {
  await page.goto(`/w/${workspaceId}/s/${streamId}?settings=workspace-emoji${search}`)
  return page.getByRole("region", { name: "Custom emoji" })
}

async function startImportViaApi(page: Page, workspaceId: string): Promise<string> {
  const response = await page.request.post(`/api/workspaces/${workspaceId}/emoji-imports`, {
    data: { url: FAKE_GITHUB_PACK.url },
  })
  await expectApiOk(response, "Start emoji import")
  return ((await response.json()) as { import: { id: string } }).import.id
}

function importDialog(page: Page): Locator {
  return page.getByRole("dialog", { name: "Import pack" })
}

function rows(dialog: Locator): Locator {
  return dialog.locator('li[data-slot="pending-emoji"]')
}

function row(dialog: Locator, path: string): Locator {
  return rows(dialog).filter({ has: dialog.page().getByRole("textbox", { name: `Name for ${path}` }) })
}

function packGroup(section: Locator): Locator {
  return section.getByRole("group", { name: FAKE_GITHUB_PACK.repository })
}

async function importViaLink(section: Locator): Promise<Locator> {
  const page = section.page()
  await section.getByRole("link", { name: "Import pack" }).click()
  const dialog = importDialog(page)
  await dialog.getByLabel("Pack link").fill(FAKE_GITHUB_PACK.url)
  await dialog.getByRole("button", { name: "Import" }).click()
  return dialog
}

async function names(dialog: Locator): Promise<string[]> {
  return rows(dialog)
    .getByRole("textbox")
    .evaluateAll((inputs) => inputs.map((input) => (input as HTMLInputElement).value))
}

async function expectAllFilled(dialog: Locator): Promise<void> {
  await expect(rows(dialog).locator("img")).toHaveCount(FAKE_GITHUB_PACK.paths.length, { timeout: FILL_TIMEOUT })
  await expect(dialog.locator(LOADING)).toHaveCount(0)
}

async function setup(page: Page, prefix: string) {
  const fixture = await loginAndCreateWorkspaceViaApi(page, prefix)
  const streamId = await createChannelViaApi(page, fixture.workspaceId, `${prefix}-${fixture.testId}`, "public")
  return { ...fixture, streamId }
}

test.describe("Emoji pack import", () => {
  test("should show a cell per image before its picture, then fill the pictures in live, when a pack link is imported", async ({
    page,
  }, testInfo) => {
    test.setTimeout(60_000)
    const { workspaceId, streamId } = await setup(page, "pack-live")
    const section = await openEmojiSettings(page, workspaceId, streamId)
    await page.evaluate(() => Object.assign(window, { __packImportSamePage: true }))

    const dialog = await importViaLink(section)
    const last = row(dialog, FAKE_GITHUB_PACK.paths.at(-1)!)
    await expect(last).toBeVisible({ timeout: FILL_TIMEOUT })
    await expect(last.locator(LOADING)).toBeVisible()
    expect(await names(dialog)).toEqual(FAKE_GITHUB_PACK.names)
    await expect(rows(dialog).locator("img").first()).toBeVisible({ timeout: FILL_TIMEOUT })
    await page.screenshot({ path: testInfo.outputPath("review-mid-fill-desktop.png") })

    await expectAllFilled(dialog)
    await expect(dialog.getByRole("button", { name: `Add ${FAKE_GITHUB_PACK.names.length}` })).toBeEnabled()
    await page.screenshot({ path: testInfo.outputPath("review-complete-desktop.png") })
    expect(await page.evaluate(() => (window as { __packImportSamePage?: boolean }).__packImportSamePage)).toBe(true)
  })

  test("should land on the same grid when the review is reloaded mid-fill", async ({ page }) => {
    test.setTimeout(60_000)
    const { workspaceId, streamId } = await setup(page, "pack-reload")
    const dialog = await importViaLink(await openEmojiSettings(page, workspaceId, streamId))
    await expect(rows(dialog)).toHaveCount(FAKE_GITHUB_PACK.paths.length, { timeout: FILL_TIMEOUT })
    await expect(rows(dialog).locator("img").first()).toBeVisible({ timeout: FILL_TIMEOUT })
    await expect(row(dialog, FAKE_GITHUB_PACK.paths.at(-1)!).locator(LOADING)).toBeVisible()
    const importId = new URL(page.url()).searchParams.get("emoji-import")

    await page.reload()

    await expect(rows(dialog)).toHaveCount(FAKE_GITHUB_PACK.paths.length, { timeout: FILL_TIMEOUT })
    expect({ url: new URL(page.url()).searchParams.get("emoji-import"), names: await names(dialog) }).toEqual({
      url: importId,
      names: FAKE_GITHUB_PACK.names,
    })
    expect(importId).toMatch(/^emoji_import_/)
    await expectAllFilled(dialog)
  })

  test("should add the renamed emoji for every member without a reload when the review is confirmed", async ({
    page,
    browser,
  }) => {
    test.setTimeout(90_000)
    const { workspaceId, streamId, testId } = await setup(page, "pack-confirm")
    const peer = await joinWorkspace(browser, workspaceId, "pack-peer", testId)
    const peerSection = await openEmojiSettings(peer.page, workspaceId, streamId)
    await expect(peerSection.getByText("No custom emoji yet.")).toBeVisible({ timeout: FILL_TIMEOUT })

    const importId = await startImportViaApi(page, workspaceId)
    const section = await openEmojiSettings(page, workspaceId, streamId, `&emoji-import=${importId}`)
    const dialog = importDialog(page)
    await expectAllFilled(dialog)

    const [first, second] = FAKE_GITHUB_PACK.paths
    const rename = dialog.getByRole("textbox", { name: `Name for ${first}` })
    await rename.fill("alpha_party")
    await dialog.getByRole("button", { name: `Remove ${second}` }).click()
    await dialog.getByRole("button", { name: `Add ${FAKE_GITHUB_PACK.names.length - 1}` }).click()
    await expect(dialog).toBeHidden({ timeout: FILL_TIMEOUT })
    expect(new URL(page.url()).searchParams.has("emoji-import")).toBe(false)

    const added = section.locator('li[data-slot="custom-emoji"]')
    await expect(added.filter({ hasText: ":alpha_party:" }).locator('img[alt=":alpha_party:"]')).toBeVisible()
    await expect(added.filter({ hasText: ":cat_nod:" })).toBeVisible()
    await expect(added.filter({ hasText: ":beta_blob:" })).toHaveCount(0)
    await expect(added.filter({ hasText: ":alpha_wave:" })).toHaveCount(0)
    await expect(packGroup(section).getByRole("link")).toHaveAttribute("href", FAKE_GITHUB_PACK.url)
    await expect(packGroup(section).locator('li[data-slot="custom-emoji"]')).toHaveCount(
      FAKE_GITHUB_PACK.names.length - 1
    )

    await expect(
      packGroup(peerSection).locator('li[data-slot="custom-emoji"]').filter({ hasText: ":alpha_party:" })
    ).toBeVisible({ timeout: FILL_TIMEOUT })
    await peer.context.close()
  })

  test("should offer what changed when a pack is checked for updates, and apply what is confirmed", async ({
    page,
  }, testInfo) => {
    test.setTimeout(90_000)
    const { workspaceId, streamId, testId } = await setup(page, "pack-recheck")
    const pack = fakeGithubMovingPack(testId.toLowerCase())
    const started = await page.request.post(`/api/workspaces/${workspaceId}/emoji-imports`, {
      data: { url: pack.url },
    })
    await expectApiOk(started, "Start emoji import")
    const importId = ((await started.json()) as { import: { id: string } }).import.id
    const section = await openEmojiSettings(page, workspaceId, streamId, `&emoji-import=${importId}`)
    const dialog = importDialog(page)
    await expect(rows(dialog).locator("img")).toHaveCount(4, { timeout: FILL_TIMEOUT })
    await dialog.getByRole("button", { name: `Remove ${pack.leftOut.path}` }).click()
    await dialog.getByRole("button", { name: "Add 3" }).click()
    await expect(dialog).toBeHidden({ timeout: FILL_TIMEOUT })

    const group = section.getByRole("group", { name: pack.repository })
    const imageOf = (name: string) =>
      group
        .locator('li[data-slot="custom-emoji"]')
        .filter({ hasText: `:${name}:` })
        .locator("img")
    const changedBefore = await imageOf(pack.changed.name).getAttribute("src")
    const moved = await page.request.put(`http://localhost:${process.env.FAKE_GITHUB_PORT}${pack.movePath}`)
    expect(moved.status()).toBe(204)

    await group.getByRole("button", { name: `Check ${pack.repository} for updates` }).click()
    const part = (name: string) => dialog.getByRole("region", { name })
    await expect(part("Changed").locator("img")).toHaveCount(2, { timeout: FILL_TIMEOUT })
    const replace = part("Changed").getByRole("checkbox", { name: `Replace :${pack.changed.name}:` })
    const remove = part("No longer in the pack").getByRole("checkbox", { name: `Remove :${pack.gone.name}:` })
    await expect(part("New").getByRole("textbox", { name: `Name for ${pack.added.path}` })).toHaveValue(pack.added.name)
    await expect(part("Skipped").getByRole("button", { name: `Add ${pack.leftOut.path}` })).toBeVisible()
    await expect(replace).toBeChecked()
    await expect(remove).not.toBeChecked()
    await expect(dialog.getByText("1 unchanged")).toBeVisible()
    await page.screenshot({ path: testInfo.outputPath("recheck-review-desktop.png") })

    await remove.check()
    await dialog.getByRole("button", { name: "Apply 3 changes" }).click()
    await expect(dialog).toBeHidden({ timeout: FILL_TIMEOUT })

    await expect(group.locator('li[data-slot="custom-emoji"]')).toHaveText([
      new RegExp(`:${pack.unchanged.name}:`),
      new RegExp(`:${pack.changed.name}:`),
      new RegExp(`:${pack.added.name}:`),
    ])
    await expect(imageOf(pack.changed.name)).not.toHaveAttribute("src", changedBefore!)
    await expect(imageOf(pack.changed.name)).toHaveJSProperty("complete", true)
    expect(await imageOf(pack.changed.name).evaluate((img: HTMLImageElement) => img.naturalWidth)).toBeGreaterThan(0)
  })

  test.describe("on a phone", () => {
    test.use({ hasTouch: true })

    test("should review, rename and confirm a pack in the sheet when on a phone", async ({ page }, testInfo) => {
      test.setTimeout(60_000)
      const { workspaceId, streamId } = await setup(page, "pack-phone")
      await page.setViewportSize(PHONE)
      const importId = await startImportViaApi(page, workspaceId)
      const section = await openEmojiSettings(page, workspaceId, streamId, `&emoji-import=${importId}`)
      const dialog = importDialog(page)
      await expect(rows(dialog)).toHaveCount(FAKE_GITHUB_PACK.paths.length, { timeout: FILL_TIMEOUT })
      await expect(rows(dialog).locator("img").first()).toBeVisible({ timeout: FILL_TIMEOUT })
      await page.screenshot({ path: testInfo.outputPath("review-mid-fill-phone.png") })

      await expectAllFilled(dialog)
      await page.screenshot({ path: testInfo.outputPath("review-complete-phone.png") })
      await dialog.getByRole("textbox", { name: `Name for ${FAKE_GITHUB_PACK.paths[0]}` }).fill("alpha_phone")
      await dialog.getByRole("button", { name: `Add ${FAKE_GITHUB_PACK.names.length}` }).tap()
      await expect(dialog).toBeHidden({ timeout: FILL_TIMEOUT })
      await expect(section.locator('li[data-slot="custom-emoji"]').filter({ hasText: ":alpha_phone:" })).toBeVisible()
    })
  })
})
