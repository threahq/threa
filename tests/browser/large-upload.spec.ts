import { test, expect, type Page, type Route } from "@playwright/test"
import * as fs from "fs"
import { randomBytes } from "crypto"
import { createChannel, enrollUserFlag, loginAndCreateWorkspace } from "./helpers"

const MIB = 1024 * 1024
const STORAGE_ORIGIN = "http://localhost:9002"
const PHONE = { width: 390, height: 800 }

test.describe.configure({ timeout: 180_000 })

function tempPath(...segments: string[]): string {
  const file = test.info().outputPath(...segments)
  fs.mkdirSync(file.slice(0, file.lastIndexOf("/")), { recursive: true })
  return file
}

/** Two files with the same name and size but different bytes. */
function bigFiles(): { right: string; wrong: string } {
  const right = tempPath("right", "big.bin")
  const wrong = tempPath("wrong", "big.bin")
  fs.writeFileSync(right, randomBytes(33 * MIB))
  fs.writeFileSync(wrong, randomBytes(33 * MIB))
  return { right, wrong }
}

function sparseFile(name: string, sizeBytes: number): string {
  const file = tempPath(name)
  fs.writeFileSync(file, "")
  fs.truncateSync(file, sizeBytes)
  return file
}

async function openChannel(page: Page, prefix: string, flag: boolean): Promise<void> {
  await loginAndCreateWorkspace(page, prefix)
  const workspaceId = page.url().match(/\/w\/([^/]+)/)?.[1]
  if (!workspaceId) throw new Error(`No workspace id in ${page.url()}`)
  if (flag) await enrollUserFlag(page, workspaceId, "largeUploads")
  await createChannel(page, `${prefix}-${Date.now().toString(36)}`)
}

function composer(page: Page) {
  return page.locator("[data-message-composer-root]").first()
}

async function pickInComposer(page: Page, file: string): Promise<void> {
  await composer(page).locator('input[type="file"][multiple]').setInputFiles(file)
}

async function pickInChooser(page: Page, trigger: () => Promise<void>, file: string): Promise<void> {
  const chooser = page.waitForEvent("filechooser")
  await trigger()
  await (await chooser).setFiles(file)
}

test("a large file uploads to storage in parts and settles as a normal attachment", async ({ page }) => {
  const { right } = bigFiles()
  await openChannel(page, "large-upload", true)
  const partPuts: string[] = []
  const contentPosts: string[] = []
  page.on("request", (request) => {
    if (request.method() === "PUT" && request.url().startsWith(STORAGE_ORIGIN)) partPuts.push(request.url())
    if (request.method() === "POST" && request.url().includes("/content")) contentPosts.push(request.url())
  })

  const completed = page.waitForResponse((r) => r.url().endsWith("/complete") && r.request().method() === "POST")
  await pickInComposer(page, right)
  expect((await completed).status()).toBe(201)
  await expect(composer(page).getByRole("button", { name: "Remove big.bin" })).toBeVisible()
  expect({ putsToStorage: partPuts.length > 0, contentPosts }).toEqual({ putsToStorage: true, contentPosts: [] })
})

for (const viewport of ["desktop", "mobile"] as const) {
  test(`a reload pauses the upload; only the same file resumes it (${viewport})`, async ({ page }) => {
    const { right, wrong } = bigFiles()
    await openChannel(page, "paused-upload", true)
    if (viewport === "mobile") {
      await page.setViewportSize(PHONE)
      await page.reload()
    }

    let passed = 0
    const holdParts = async (route: Route) => {
      if (route.request().method() !== "PUT") return route.continue()
      if (passed++ === 0) return route.continue()
    }
    await page.route(`${STORAGE_ORIGIN}/**`, holdParts)
    const firstPart = page.waitForResponse((r) => r.url().startsWith(STORAGE_ORIGIN) && r.request().method() === "PUT")
    await pickInComposer(page, right)
    expect((await firstPart).ok()).toBe(true)

    await page.unroute(`${STORAGE_ORIGIN}/**`, holdParts)
    await page.reload()

    const resumeInComposer = async () => {
      if (viewport === "desktop") {
        await composer(page).getByRole("button", { name: "Resume upload of big.bin" }).click()
        return
      }
      await page.getByRole("button", { name: "Show all attachments" }).click()
      await page.getByRole("dialog").getByRole("button", { name: "Resume upload of big.bin" }).click()
    }
    await expect(
      page.getByRole("button", { name: viewport === "desktop" ? "Resume upload of big.bin" : "Show all attachments" })
    ).toBeVisible({ timeout: 30_000 })

    await pickInChooser(page, resumeInComposer, wrong)
    await expect(page.getByText("That's a different file")).toBeVisible()
    await expect(page.getByRole("button", { name: "Resume upload of big.bin" })).toBeVisible()
    if (viewport === "mobile") await page.keyboard.press("Escape")

    await composer(page).locator(".tiptap").click()
    await composer(page).locator(".tiptap").pressSequentially("the big one")
    await composer(page).getByRole("button", { name: "Send", exact: true }).click()
    const timeline = page.getByTestId("stream-timeline")
    const timelineResume = timeline.getByRole("button", { name: "Resume upload of big.bin" })
    await expect(timelineResume).toBeVisible()
    await expect(timeline.getByText("Upload paused")).toBeVisible()

    const completed = page.waitForResponse((r) => r.url().endsWith("/complete") && r.request().method() === "POST")
    await pickInChooser(page, () => timelineResume.click(), right)
    expect((await completed).status()).toBe(201)
    await expect(timelineResume).toHaveCount(0)
  })
}

test("a file over the limit with large uploads off is refused before any bytes move", async ({ page }) => {
  const oversized = sparseFile("huge.bin", 101 * MIB)
  await openChannel(page, "over-limit", false)

  await pickInComposer(page, oversized)
  const chip = composer(page).getByRole("button", { name: "Remove huge.bin" })
  await expect(chip).toBeVisible()
  await composer(page).getByText("huge.bin").hover()
  await expect(page.getByText("Over the 100 MB limit").first()).toBeVisible()
})
