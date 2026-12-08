import { test, expect, type Page, type Locator } from "@playwright/test"
import { expectApiOk, loginAndCreateWorkspace } from "./helpers"

/**
 * Regression coverage for the composer clipboard roundtrip:
 *
 * 1. A message containing every block/chip style, sent, then "Copy as
 *    Markdown" → pasted into the composer → sent again must produce the
 *    identical markdown (parseMarkdown is a true inverse of
 *    serializeToMarkdown for the wire format).
 * 2. Copy/cut from the composer itself must put markdown on the clipboard
 *    (the editor's `clipboardTextSerializer`), so cut → paste restores the
 *    full document instead of flattening it to plain text.
 */

/**
 * Canonical wire-format markdown containing every style the composer can
 * hold: heading, inline marks, mention/channel pointer chips, emoji, fenced
 * code, nested bullet + ordered lists, a multi-paragraph blockquote, a
 * quote-reply chip, and a shared-message chip. Written as a
 * serializeToMarkdown fixed point so every roundtrip compares by string
 * equality.
 */
function buildCanonicalMarkdown(refs: { streamId: string; messageId: string; authorId: string }): string {
  return [
    "## Roundtrip heading",
    "",
    "**bold** *italic* ~~strike~~ `code` and [link](https://example.com)",
    "",
    "[@alice](user:usr_01ROUNDTRIP) and [#general](channel:stream_01ROUNDTRIP) 🎉",
    "",
    "```ts",
    "const x = 1",
    'console.log("hi")',
    "```",
    "",
    "- one",
    "- two",
    "  - nested",
    "- three",
    "",
    "1. first",
    "2. second",
    "",
    "> quoted one",
    "> quoted two",
    "",
    "> reply snippet",
    ">",
    `> — [Alice](quote:${refs.streamId}/${refs.messageId}/${refs.authorId}/user)`,
    "",
    `Shared a message from [Alice](shared-message:${refs.streamId}/${refs.messageId})`,
    "",
    "tail paragraph",
  ].join("\n")
}

function composerEditor(page: Page): Locator {
  return page.getByRole("main").locator("[contenteditable='true']").first()
}

async function pastePlainText(page: Page, text: string): Promise<void> {
  await composerEditor(page).click()
  await page.evaluate((value) => {
    const editor = document.querySelector("main [contenteditable='true']")
    if (!editor) throw new Error("Editor not found")
    const clipboardData = new DataTransfer()
    clipboardData.setData("text/plain", value)
    editor.dispatchEvent(new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }))
  }, text)
}

/**
 * Fire a synthetic copy/cut on the editor selection and return what the
 * editor wrote to `text/plain` — i.e. the output of the composer's
 * `clipboardTextSerializer`.
 */
async function captureEditorClipboard(page: Page, kind: "copy" | "cut"): Promise<string> {
  return page.evaluate((eventKind) => {
    const editor = document.querySelector("main [contenteditable='true']")
    if (!editor) throw new Error("Editor not found")
    const clipboardData = new DataTransfer()
    editor.dispatchEvent(new ClipboardEvent(eventKind, { clipboardData, bubbles: true, cancelable: true }))
    return clipboardData.getData("text/plain")
  }, kind)
}

async function expectCanonicalComposerClipboard(page: Page, markdown: string): Promise<void> {
  // Ctrl-A reaches ProseMirror's selection state; native Meta-A can leave it stale.
  await expect(async () => {
    await composerEditor(page).getByText("tail paragraph").click()
    await page.keyboard.press("Control+a")
    expect(await captureEditorClipboard(page, "copy")).toBe(markdown)
  }).toPass({ timeout: 10000 })
}

/** Every style from {@link buildCanonicalMarkdown}, asserted against the live editor DOM. */
async function expectEditorHasAllStyles(page: Page): Promise<void> {
  const editor = composerEditor(page)
  await expect(editor.locator("h2")).toHaveText("Roundtrip heading")
  await expect(editor.locator("strong")).toHaveText("bold")
  await expect(editor.locator("em")).toHaveText("italic")
  await expect(editor.locator("s")).toHaveText("strike")
  await expect(editor.locator("a[href='https://example.com']")).toHaveText("link")
  await expect(editor.locator("[data-id='usr_01ROUNDTRIP']")).toBeVisible()
  await expect(editor.locator("[data-id='stream_01ROUNDTRIP']")).toBeVisible()
  await expect(editor.locator("pre code")).toContainText('console.log("hi")')
  // Nested bullet list: "nested" sits inside a list within a list item.
  await expect(editor.locator("ul ul li")).toHaveText("nested")
  await expect(editor.locator("ol li")).toHaveCount(2)
  await expect(editor.locator("blockquote").first()).toContainText("quoted one")
  await expect(editor.locator("blockquote").first()).toContainText("quoted two")
  await expect(editor.locator("[data-type='quote-reply']")).toBeVisible()
  await expect(editor.locator("[data-type='shared-message']")).toBeVisible()
}

async function sendComposerContent(page: Page): Promise<void> {
  await page.getByRole("main").getByRole("button", { name: "Send", exact: true }).click()
  await expect(composerEditor(page)).not.toContainText("tail paragraph")
}

function sentMessageRows(page: Page): Locator {
  return page.getByRole("main").locator('[data-message-id^="msg_"]').filter({ hasText: "tail paragraph" })
}

async function copyMessageAsMarkdown(page: Page, row: Locator): Promise<string> {
  // Hover the row body (not the action pill area — resting on the pill's
  // other buttons pops their tooltips over the target), then click the
  // revealed actions button directly. The pill takes pointer events only while
  // its row is hovered, so a timeline scroll under the resting mouse leaves a
  // plain click retrying forever: re-hover and re-click instead.
  const actionsButton = row.getByRole("button", { name: "Message actions" })
  const copyItem = page.getByRole("menuitem", { name: "Copy as Markdown" })
  await expect(async () => {
    await row.hover()
    await actionsButton.click({ timeout: 2000 })
    await expect(copyItem).toBeVisible({ timeout: 2000 })
  }).toPass()
  await copyItem.click()
  return page.evaluate(() => navigator.clipboard.readText())
}

test.use({ permissions: ["clipboard-read", "clipboard-write"] })

test.describe("Composer copy/paste roundtrip", () => {
  let canonicalMarkdown: string
  let authorName: string

  test.beforeEach(async ({ page }) => {
    const { name } = await loginAndCreateWorkspace(page, "copy-roundtrip")
    authorName = name
    const workspaceId = page.url().match(/\/w\/([^/]+)/)?.[1] ?? ""
    expect(workspaceId).not.toBe("")
    const response = await page.request.post(`/api/workspaces/${workspaceId}/streams`, {
      data: { type: "scratchpad" },
    })
    await expectApiOk(response, "Create scratchpad")
    const body = (await response.json()) as { stream: { id: string } }
    const streamId = body.stream.id

    // The quote-reply and shared-message pointers must reference a message
    // that actually exists — the backend's share-recording step 400s
    // (SHARE_SOURCE_MESSAGE_NOT_FOUND) on a fabricated id. The body has to be
    // the quoted text too: the server derives a quote from the span it names in
    // the source, so a snippet that appears nowhere in it is refused. The seed
    // is never edited, so both pointers pin revision 1 and the canonical
    // markdown below is already the fixed point the roundtrip compares against.
    const seedResponse = await page.request.post(`/api/workspaces/${workspaceId}/messages`, {
      data: {
        streamId,
        contentJson: {
          type: "doc",
          content: [{ type: "paragraph", content: [{ type: "text", text: "reply snippet" }] }],
        },
        contentMarkdown: "reply snippet",
      },
    })
    await expectApiOk(seedResponse, "Send seed message")
    const seedBody = (await seedResponse.json()) as { message: { id: string; authorId: string } }
    canonicalMarkdown = buildCanonicalMarkdown({
      streamId,
      messageId: seedBody.message.id,
      authorId: seedBody.message.authorId,
    })

    await page.goto(`/w/${workspaceId}/s/${streamId}`)
    await expect(composerEditor(page)).toBeVisible({ timeout: 10000 })
  })

  test("send → Copy as Markdown → paste → send preserves every style", async ({ page }) => {
    await pastePlainText(page, canonicalMarkdown)
    await expectEditorHasAllStyles(page)
    await sendComposerContent(page)

    // Three normalizations the send pipeline is allowed to make, and nothing
    // else: the pasted 🎉 becomes an emoji atom whose wire form is the
    // shortcode; both pointers come back pinned to the source's revision; and
    // the quote's attribution is re-derived from the author id, so a pasted
    // name is replaced by the real one. All three are fixed points — the
    // second cycle returns this string unchanged.
    const expectedSentMarkdown = canonicalMarkdown
      .replace("🎉", ":tada:")
      .replace(/\(quote:([^)]*)\)/, "(quote:$1?v=1)")
      .replace(/\(shared-message:([^)]*)\)/, "(shared-message:$1?v=1)")
      .replace("> — [Alice](quote:", `> — [${authorName}](quote:`)

    const firstRow = sentMessageRows(page).first()
    await expect(firstRow).toBeVisible({ timeout: 10000 })
    const copiedMarkdown = await copyMessageAsMarkdown(page, firstRow)
    expect(copiedMarkdown).toBe(expectedSentMarkdown)

    await pastePlainText(page, copiedMarkdown)
    await expectEditorHasAllStyles(page)
    await sendComposerContent(page)

    const secondRow = sentMessageRows(page).nth(1)
    await expect(secondRow).toBeVisible({ timeout: 10000 })
    const secondMarkdown = await copyMessageAsMarkdown(page, secondRow)
    expect(secondMarkdown).toBe(expectedSentMarkdown)
  })

  test("should preserve the complete document when a paste immediately follows a cut", async ({ page }) => {
    await pastePlainText(page, canonicalMarkdown)
    await expectEditorHasAllStyles(page)
    await expectCanonicalComposerClipboard(page, canonicalMarkdown)

    const cut = await page.evaluate(() => {
      const editor = document.querySelector("main [contenteditable='true']")
      if (!editor) throw new Error("Editor not found")
      const clipboardData = new DataTransfer()
      editor.dispatchEvent(new ClipboardEvent("cut", { clipboardData, bubbles: true, cancelable: true }))
      const markdown = clipboardData.getData("text/plain")
      const pasteData = new DataTransfer()
      pasteData.setData("text/plain", markdown)
      editor.dispatchEvent(new ClipboardEvent("paste", { clipboardData: pasteData, bubbles: true, cancelable: true }))
      return markdown
    })

    expect(cut).toBe(canonicalMarkdown)
    await expectEditorHasAllStyles(page)
    await expectCanonicalComposerClipboard(page, canonicalMarkdown)
  })

  /**
   * Copying from strictly inside a block must not carry that block's own
   * markdown: the fence/quote marker/bullet belongs to text the selection
   * never touched, and pasting it back into the block wrote it out literally.
   */

  /**
   * Paste-without-formatting must land the text, not the markdown that carries
   * its styling — the clipboard's `text/plain` flavour is markdown, and it used
   * to be inserted literally.
   */
})
