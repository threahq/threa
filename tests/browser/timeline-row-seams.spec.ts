import { test, expect, type Page } from "@playwright/test"
import { loginAndCreateWorkspace, createChannel, workspaceIdFromUrl } from "./helpers"

/**
 * Timeline rows sit at fractional offsets (measured heights like 104.25px). A
 * bot or persona row paints a translucent accent tint, so if neighbouring rows
 * ever snap apart or overlap, the seam shows as a thin line between consecutive
 * messages from the same agent. Reads the rendered pixels down the tinted gutter
 * of a bot run: every pixel row must match the run's tint.
 */

test.describe.configure({ timeout: 120_000 })

const DPR = 3

test.use({
  viewport: { width: 412, height: 780 },
  deviceScaleFactor: DPR,
  hasTouch: true,
  isMobile: true,
  colorScheme: "dark",
})

async function seedBotRun(page: Page, messages: string[]) {
  const { testId } = await loginAndCreateWorkspace(page, "row-seams")
  await createChannel(page, `seams-${testId}`)
  const workspaceId = workspaceIdFromUrl(page)
  const streamId = page.url().match(/\/s\/([^/?]+)/)![1]

  const botRes = await page.request.post(`/api/workspaces/${workspaceId}/bots`, {
    data: { name: `Seams ${testId}`, slug: `seams-${testId}` },
  })
  expect(botRes.status(), await botRes.text()).toBe(201)
  const botId = ((await botRes.json()) as { data: { id: string } }).data.id
  const keyRes = await page.request.post(`/api/workspaces/${workspaceId}/bots/${botId}/keys`, {
    data: { name: "seams", scopes: ["messages:write", "streams:read"] },
  })
  expect(keyRes.status(), await keyRes.text()).toBe(201)
  const headers = { Authorization: `Bearer ${((await keyRes.json()) as { value: string }).value}` }
  const grantRes = await page.request.post(`/api/workspaces/${workspaceId}/bots/${botId}/streams/${streamId}/grant`)
  expect(grantRes.ok(), await grantRes.text()).toBe(true)

  for (const content of messages) {
    const res = await page.request.post(`/api/v1/workspaces/${workspaceId}/streams/${streamId}/messages`, {
      headers,
      data: { content },
    })
    expect(res.ok(), await res.text()).toBe(true)
  }
}

/** RGB of each device-pixel row in a 1px-wide CSS column, top to bottom. */
async function pixelColumn(page: Page, clip: { x: number; y: number; height: number }) {
  const png = await page.screenshot({ clip: { ...clip, width: 1 }, scale: "device" })
  return page.evaluate(async (base64) => {
    const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0))
    const bitmap = await createImageBitmap(new Blob([bytes], { type: "image/png" }))
    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height)
    const ctx = canvas.getContext("2d")!
    ctx.drawImage(bitmap, 0, 0)
    const data = ctx.getImageData(0, 0, bitmap.width, bitmap.height).data
    const column: [number, number, number][] = []
    for (let y = 0; y < bitmap.height; y++) {
      const i = y * bitmap.width * 4
      column.push([data[i], data[i + 1], data[i + 2]])
    }
    return column
  }, png.toString("base64"))
}

test("should paint consecutive bot messages as one unbroken tint when rows sit at fractional offsets", async ({
  page,
}) => {
  await seedBotRun(page, [
    "Mapped the current upload path end to end, where the cap lives and who reads the bytes. Checked each layer.",
    "**The 100 MB cap is enforced in two places** and Cloudflare caps requests too. `backend/src/middleware/upload.ts`",
    "A third message from the same bot.",
  ])
  await page.reload()
  const rows = page.getByRole("main").locator(".message-item")
  await expect(rows).toHaveCount(3, { timeout: 30_000 })
  await expect(page.getByTestId("settle-mask")).toHaveCount(0)

  const boxes = await rows.evaluateAll((els) => els.map((el) => el.getBoundingClientRect().toJSON() as DOMRect))
  // The seam only exists between rows whose shared edge falls between device pixels.
  expect(boxes.slice(1).some((box) => box.top * DPR !== Math.round(box.top * DPR))).toBe(true)

  // Inside the gutter, right of the 3px accent stripe and left of the avatar:
  // only the row backgrounds paint here, and the tint varies horizontally only.
  const first = boxes[0]
  const last = boxes[boxes.length - 1]
  const column = await pixelColumn(page, {
    x: first.left + 7,
    y: Math.ceil(first.top) + 1,
    height: Math.floor(last.bottom) - Math.ceil(first.top) - 2,
  })
  const [reference] = column
  const off = column
    .map((rgb, y) => ({ y, rgb }))
    .filter(({ rgb }) => rgb.some((channel, i) => Math.abs(channel - reference[i]) > 2))
  expect(off).toEqual([])
})
