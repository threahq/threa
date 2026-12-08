import { test, expect, type Locator, type Page } from "@playwright/test"
import { createChannel, expectApiOk, loginAndCreateWorkspace } from "./helpers"

/**
 * E2E coverage for quoting part of a message. The contract the plan sets:
 * a selection-driven quote is pinned to the revision the reader saw and to the
 * span they highlighted, and the stored snippet is the formatted slice of that
 * span — not the flat string the DOM handed us. Legacy quotes, which carry no
 * pin, must keep working: the server locates their snippet and pins them.
 */

interface QuoteAttrs {
  messageId: string
  snippet: string
  version: number | null
  range: { from: number; to: number } | null
}

function workspaceAndStream(page: Page): { workspaceId: string; streamId: string } {
  const match = page.url().match(/\/w\/([^/]+)\/s\/([^/?]+)/)
  expect(match, "workspace + stream should be resolvable from the URL").toBeTruthy()
  return { workspaceId: match![1], streamId: match![2] }
}

async function sendMessage(page: Page, content: unknown[], contentMarkdown: string): Promise<string> {
  const { workspaceId, streamId } = workspaceAndStream(page)
  const response = await page.request.post(`/api/workspaces/${workspaceId}/messages`, {
    data: { streamId, contentJson: { type: "doc", content }, contentMarkdown },
  })
  await expectApiOk(response, "Create message")
  const body = (await response.json()) as { message?: { id: string } }
  return body.message?.id ?? ""
}

/**
 * Send a message whose body carries a bold run, so a selection that starts
 * inside the mark and ends outside it exercises a real slice.
 */
function sendBoldMessage(page: Page, prefix: string, bold: string, suffix: string): Promise<string> {
  const paragraph = {
    type: "paragraph",
    content: [
      { type: "text", text: prefix },
      { type: "text", text: bold, marks: [{ type: "bold" }] },
      { type: "text", text: suffix },
    ],
  }
  return sendMessage(page, [paragraph], `${prefix}**${bold}**${suffix}`)
}

function mainMessageRow(page: Page, text: string): Locator {
  return page.getByRole("main").locator("[data-message-id]").filter({ hasText: text }).first()
}

interface SelectionEnd {
  messageId: string
  text: string
}

/**
 * Put the browser's selection from the start of `from.text` through the end of
 * `to.text`, each found in its message's rendered body. Driven in the page
 * because the quote toolbar reads `window.getSelection()`, which Playwright's
 * own APIs cannot set.
 */
async function selectAcross(page: Page, from: SelectionEnd, to: SelectionEnd): Promise<void> {
  await page.evaluate(
    ({ from, to }) => {
      const textNodeWith = ({ messageId, text }: SelectionEnd): Text => {
        const body = document.querySelector(`[data-message-id="${messageId}"] .message-content .markdown-content`)
        if (!body) throw new Error(`No rendered body for ${messageId}`)

        const walker = document.createTreeWalker(body, NodeFilter.SHOW_TEXT)
        for (let node = walker.nextNode(); node; node = walker.nextNode()) {
          if ((node as Text).data.includes(text)) return node as Text
        }
        throw new Error(`Could not locate "${text}" in ${messageId}`)
      }

      const startNode = textNodeWith(from)
      const endNode = textNodeWith(to)
      const range = document.createRange()
      range.setStart(startNode, startNode.data.indexOf(from.text))
      range.setEnd(endNode, endNode.data.indexOf(to.text) + to.text.length)

      const selection = window.getSelection()
      selection?.removeAllRanges()
      selection?.addRange(range)
      document.dispatchEvent(new Event("selectionchange"))
    },
    { from, to }
  )
}

/**
 * The quote node stored on the message whose body contains `marker`.
 *
 * Polled: the row is on screen as soon as it renders optimistically, which is
 * before the server has the event, so a single read races the send.
 */
async function storedQuoteAttrs(page: Page, marker: string): Promise<QuoteAttrs> {
  const { workspaceId, streamId } = workspaceAndStream(page)

  const readQuotes = async (): Promise<QuoteAttrs[] | null> => {
    const response = await page.request.get(`/api/workspaces/${workspaceId}/streams/${streamId}/events?limit=100`)
    if (!response.ok()) return null
    const body = (await response.json()) as {
      events: Array<{ eventType: string; payload?: { contentMarkdown?: string; contentJson?: unknown } }>
    }
    const event = body.events.find(
      (candidate) => candidate.eventType === "message_created" && candidate.payload?.contentMarkdown?.includes(marker)
    )
    if (!event) return null

    const found: QuoteAttrs[] = []
    const walk = (node: unknown): void => {
      if (!node || typeof node !== "object") return
      const typed = node as { type?: string; attrs?: QuoteAttrs; content?: unknown[] }
      if (typed.type === "quoteReply" && typed.attrs) found.push(typed.attrs)
      for (const child of typed.content ?? []) walk(child)
    }
    walk(event.payload?.contentJson)
    return found
  }

  await expect
    .poll(async () => (await readQuotes())?.length ?? 0, {
      timeout: 10000,
      message: `stored message carrying "${marker}" with exactly one quote node`,
    })
    .toBe(1)

  return (await readQuotes())![0]
}

test.describe("Quote by range", () => {
  test("quotes the highlighted span, pinned to the revision on screen", async ({ page }) => {
    const { testId } = await loginAndCreateWorkspace(page, "quote-range")
    await createChannel(page, `qr-${testId}`, { switchToAll: false })

    const sourceText = `deploy-${testId}`
    const sourceId = await sendBoldMessage(page, `${sourceText} is `, "blocked", " until friday")
    await expect(mainMessageRow(page, sourceText)).toBeVisible({ timeout: 10000 })

    // Keep the app in mouse mode — the floating quote button is mouse-only.
    await page.mouse.move(10, 10)
    await selectAcross(page, { messageId: sourceId, text: "blocked" }, { messageId: sourceId, text: " until" })

    const quoteButton = page.getByRole("button", { name: /^quote$/i })
    await expect(quoteButton).toBeVisible({ timeout: 10000 })
    await quoteButton.click()

    // The composer chip shows the slice, stripped to inline text (INV-60).
    const composer = page.locator("[contenteditable='true']").first()
    const chip = composer.locator("[data-type='quote-reply']")
    await expect(chip).toHaveCount(1, { timeout: 10000 })
    await expect(chip).toContainText("blocked until")
    await expect(chip).not.toContainText("**")

    const marker = `reply-${testId}`
    await composer.focus()
    await page.keyboard.type(marker)
    await page.keyboard.press("Enter")

    await expect(mainMessageRow(page, marker)).toBeVisible({ timeout: 10000 })

    const attrs = await storedQuoteAttrs(page, marker)
    expect(attrs.messageId).toBe(sourceId)
    expect(attrs.version).toBe(1)
    expect(attrs.range).not.toBeNull()
    expect(attrs.range!.to).toBeGreaterThan(attrs.range!.from)
    // The span, formatted — a flat DOM string would have lost the bold run.
    expect(attrs.snippet).toContain("**blocked**")
    expect(attrs.snippet).not.toContain("friday")

    // Rendered back into the timeline as a quote card carrying the bold word.
    const quotedRow = mainMessageRow(page, marker)
    await expect(quotedRow.locator("strong").filter({ hasText: "blocked" })).toBeVisible()
  })
})
