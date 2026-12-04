import { test, expect, type Page, type Route } from "@playwright/test"
import * as fs from "fs"
import { randomBytes } from "crypto"
import { createChannel, enrollUserFlag, loginAndCreateWorkspace } from "./helpers"

const MIB = 1024 * 1024
const PHONE = { width: 390, height: 800 }

test.describe.configure({ timeout: 180_000 })

/** A presigned part upload, whichever port the storage service listens on. */
function isPartUrl(url: URL | string): boolean {
  return new URL(url).searchParams.has("partNumber")
}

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

/**
 * The composer stores a draft's attachments asynchronously, and a reload before that write lands
 * restores the body without them. The draft's push to the server carries the attachments only once
 * the local row holds them.
 */
function draftSavedWithAttachment(page: Page) {
  return page.waitForRequest((request) => {
    if (request.method() !== "PUT" || !/\/drafts\/[^/]+$/.test(new URL(request.url()).pathname)) return false
    const body = request.postDataJSON() as { attachmentIds?: string[] } | null
    return (body?.attachmentIds?.length ?? 0) > 0
  })
}

/** Leaves no room for a device copy, so a reload has to ask for the file again. */
async function withoutRoomForCopies(page: Page): Promise<void> {
  await page.addInitScript(() => {
    navigator.storage.estimate = async () => ({ quota: 1_000_000, usage: 1_000_000 })
  })
}

function uploadRowHasCopy(page: Page): Promise<boolean> {
  return page.evaluate(async () => {
    for (const { name } of await indexedDB.databases()) {
      if (!name) continue
      const idb = await new Promise<IDBDatabase>((resolve, reject) => {
        const request = indexedDB.open(name)
        request.onsuccess = () => resolve(request.result)
        request.onerror = () => reject(request.error)
      })
      try {
        if (!idb.objectStoreNames.contains("uploadJobs")) continue
        const rows = await new Promise<Array<{ blob?: Blob }>>((resolve, reject) => {
          const request = idb.transaction("uploadJobs").objectStore("uploadJobs").getAll()
          request.onsuccess = () => resolve(request.result)
          request.onerror = () => reject(request.error)
        })
        if (rows.some((row) => row.blob)) return true
      } finally {
        idb.close()
      }
    }
    return false
  })
}

/** Attaches with every part but the first held, until the draft has saved the attachment. */
async function attachWithPartsHeld(page: Page, attach: () => Promise<void>): Promise<void> {
  let passed = 0
  const holdParts = async (route: Route) => {
    if (route.request().method() !== "PUT") return route.continue()
    if (passed++ === 0) return route.continue()
  }
  await page.route(isPartUrl, holdParts)
  const firstPart = page.waitForResponse((r) => isPartUrl(r.url()) && r.request().method() === "PUT")
  const draftSaved = draftSavedWithAttachment(page)
  await attach()
  expect((await firstPart).ok()).toBe(true)
  await draftSaved
  await page.unroute(isPartUrl, holdParts)
}

async function expectContinuesByItselfAfterReload(page: Page): Promise<void> {
  let choosers = 0
  page.on("filechooser", () => choosers++)
  const completed = page.waitForResponse((r) => r.url().endsWith("/complete") && r.request().method() === "POST")
  await page.reload()
  expect((await completed).status()).toBe(201)
  await expect(composer(page).getByRole("button", { name: "Remove big.bin" })).toBeVisible()
  expect({
    resumeButtons: await page.getByRole("button", { name: "Resume upload of big.bin" }).count(),
    choosers,
  }).toEqual({ resumeButtons: 0, choosers: 0 })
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
    if (request.method() === "PUT" && isPartUrl(request.url())) partPuts.push(request.url())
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
    await withoutRoomForCopies(page)
    await openChannel(page, "paused-upload", true)
    if (viewport === "mobile") {
      await page.setViewportSize(PHONE)
      await page.reload()
    }

    await attachWithPartsHeld(page, () => pickInComposer(page, right))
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

test("a file picked with a handle continues by itself after a reload", async ({ page }) => {
  await openChannel(page, "handle-upload", true)
  await page.evaluate(async (sizeBytes) => {
    const root = await navigator.storage.getDirectory()
    const handle = await root.getFileHandle("big.bin", { create: true })
    const writable = await handle.createWritable()
    const chunk = new Uint8Array(1024 * 1024)
    for (let written = 0; written < sizeBytes; written += chunk.length) {
      crypto.getRandomValues(chunk.subarray(0, 65536))
      await writable.write(chunk)
    }
    await writable.close()
    Object.assign(window, { showOpenFilePicker: async () => [handle] })
  }, 33 * MIB)

  await attachWithPartsHeld(page, () => composer(page).getByRole("button", { name: "Attach files" }).click())
  await expectContinuesByItselfAfterReload(page)
})

test("a file picked without a handle continues by itself from its device copy after a reload", async ({ page }) => {
  const right = tempPath("copy", "big.bin")
  fs.writeFileSync(right, randomBytes(33 * MIB))
  await openChannel(page, "copy-upload", true)

  await attachWithPartsHeld(page, () => pickInComposer(page, right))
  await expect.poll(() => uploadRowHasCopy(page), { timeout: 30_000 }).toBe(true)
  await expectContinuesByItselfAfterReload(page)
})

test("a file over the limit with large uploads off is refused before any bytes move", async ({ page }) => {
  const oversized = sparseFile("huge.bin", 101 * MIB)
  await openChannel(page, "over-limit", false)
  const transfers: string[] = []
  page.on("request", (request) => {
    const url = request.url()
    if (isPartUrl(url) || /\/attachments\/[^/]+\/(content|parts)/.test(url)) transfers.push(url)
  })

  const reserved = page.waitForResponse(
    (r) => r.url().endsWith("/attachments/reservations") && r.request().method() === "POST"
  )
  await pickInComposer(page, oversized)
  const chip = composer(page).getByRole("button", { name: "Remove huge.bin" })
  await expect(chip).toBeVisible()
  await composer(page).getByText("huge.bin").hover()
  await expect(page.getByText("Over the 100 MB limit").first()).toBeVisible()
  expect({ reserveStatus: (await reserved).status(), transfers }).toEqual({ reserveStatus: 400, transfers: [] })
})
