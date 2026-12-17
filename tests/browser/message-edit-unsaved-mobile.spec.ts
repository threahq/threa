import { test, expect, type Locator, type Page } from "@playwright/test"
import { loginAndCreateWorkspace, expectApiOk } from "./helpers"

test.describe.configure({ timeout: 120_000 })

const PHONE = { width: 390, height: 780 }

async function dragDown(page: Page, drawer: Locator, distance: number) {
  const box = (await drawer.boundingBox())!
  const x = box.x + box.width / 2
  const y = box.y + 12
  await page.mouse.move(x, y)
  await page.mouse.down()
  for (let step = 1; step <= 10; step++) {
    await page.mouse.move(x, y + (distance * step) / 10)
    await page.waitForTimeout(16)
  }
  await page.mouse.up()
}

async function longPress(page: Page, selector: string) {
  const fire = (type: string) =>
    page.evaluate(
      ({ selector, type }) => {
        const row = document.querySelector(selector)
        if (!row) throw new Error(`no element for ${selector}`)
        const box = row.getBoundingClientRect()
        const el = document.elementFromPoint(box.x + 40, box.y + box.height / 2) ?? row
        const touch = new Touch({
          identifier: 1,
          target: el,
          clientX: box.x + 40,
          clientY: box.y + box.height / 2,
          pageX: box.x + 40,
          pageY: box.y + box.height / 2,
        })
        const touches = type === "touchend" ? [] : [touch]
        el.dispatchEvent(
          new TouchEvent(type, {
            touches,
            targetTouches: touches,
            changedTouches: [touch],
            bubbles: true,
            cancelable: true,
          })
        )
      },
      { selector, type }
    )
  await fire("touchstart")
  await page.waitForTimeout(800)
  await fire("touchend")
}

async function openEdit(page: Page, rowSelector: string) {
  const edit = page.getByRole("button", { name: "Edit message" })
  await expect(async () => {
    await longPress(page, rowSelector)
    await expect(edit).toBeVisible({ timeout: 2000 })
  }).toPass({ timeout: 20000 })
  await edit.tap()
}

test.describe("Editing a message on a phone", () => {
  test.use({ hasTouch: true, isMobile: true, viewport: PHONE })

  test("a changed edit holds the drawer open, asks before it is thrown away, and survives a reload", async ({
    page,
  }) => {
    const { testId } = await loginAndCreateWorkspace(page, "edit-unsaved")
    const workspaceId = page.url().match(/\/w\/([^/]+)/)![1]
    const created = await page.request.post(`/api/workspaces/${workspaceId}/streams`, {
      data: { type: "channel", name: `edit-${testId}`, slug: `edit-${testId}`, visibility: "public" },
    })
    expectApiOk(created, "Create channel")
    const streamId = (await created.json()).stream.id as string
    expectApiOk(
      await page.request.post(`/api/workspaces/${workspaceId}/messages`, {
        data: { streamId, content: `original ${testId}` },
      }),
      "Send message"
    )
    await page.goto(`/w/${workspaceId}/s/${streamId}`)

    const row = page
      .locator("[data-message-id^='msg_']")
      .filter({ hasText: `original ${testId}` })
      .first()
    await expect(row).toBeVisible({ timeout: 20000 })
    const rowSelector = `[data-message-id="${await row.getAttribute("data-message-id")}"]`
    await openEdit(page, rowSelector)
    const editor = page.getByRole("textbox", { name: "Edit message" })
    await expect(editor).toBeVisible({ timeout: 15_000 })
    await editor.press("End")
    await page.keyboard.type(" changed")
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())

    const drawer = page.locator("[data-vaul-drawer]").filter({ has: editor })
    const bottomGap = async () => {
      const box = (await drawer.boundingBox())!
      return Math.abs(PHONE.height - (box.y + box.height))
    }
    await expect.poll(bottomGap).toBeLessThan(2)
    await dragDown(page, drawer, 400)
    await page.waitForTimeout(600)

    await expect(drawer).toBeVisible()
    expect(await bottomGap()).toBeLessThan(2)
    await expect(page.getByText("Discard your changes?")).toHaveCount(0)

    await page.getByRole("button", { name: "Cancel edit" }).tap()
    await expect(page.getByText("Discard your changes?")).toBeVisible({ timeout: 15_000 })
    await page.getByRole("button", { name: "Keep editing" }).tap()
    await expect(editor).toContainText("changed")

    await page.reload()
    await expect(row).toBeVisible({ timeout: 20000 })
    await openEdit(page, rowSelector)
    await expect(editor).toContainText("changed", { timeout: 15_000 })
    await expect(page.getByText("Unsaved changes restored")).toBeVisible()
    if (process.env.EDIT_NOTICE_SHOT) {
      await page.waitForTimeout(800)
      await page.screenshot({ path: process.env.EDIT_NOTICE_SHOT })
    }
  })
})
