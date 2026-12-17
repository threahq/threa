import { getAccountGeneration } from "@/db/event-writes"
import type { DraftAttachment } from "@/db/database"
import type { JSONContent } from "@threahq/types"
import { deleteDraftScratchpad } from "@/hooks/use-draft-scratchpads"
import { stashLoadedDraft, upsertLoadedDraft } from "@/hooks/use-draft-message"
import { isDraftId } from "@/hooks/use-stream-or-draft"
import { attachmentsApi } from "@/api/attachments"
import { readDraftTarget, writeDraftTarget, writeDraftType } from "@/lib/board-target-store"
import { NEW_MESSAGE_DRAFT_KEY } from "@/lib/board/draft-keys"

interface ShareData {
  title: string | null
  text: string | null
  url: string | null
  files: File[]
}

export class ShareAccountChangedError extends Error {
  constructor() {
    super("The account this content was shared to is no longer active")
    this.name = "ShareAccountChangedError"
  }
}

function assertSameAccount(generation: number): void {
  if (getAccountGeneration() !== generation) throw new ShareAccountChangedError()
}

function buildSharedContent(title: string | null, text: string | null, url: string | null): JSONContent {
  const nodes: JSONContent[] = []

  if (title && title !== text) {
    nodes.push({
      type: "paragraph",
      content: [{ type: "text", text: title, marks: [{ type: "bold" }] }],
    })
  }

  if (text) {
    for (const line of text.split("\n")) {
      const trimmed = line.trim()
      if (trimmed) {
        nodes.push({
          type: "paragraph",
          content: [{ type: "text", text: trimmed }],
        })
      } else {
        nodes.push({ type: "paragraph" })
      }
    }
  }

  if (url) {
    nodes.push({
      type: "paragraph",
      content: [
        {
          type: "text",
          text: url,
          marks: [{ type: "link", attrs: { href: url, target: "_blank" } }],
        },
      ],
    })
  }

  if (nodes.length === 0) {
    nodes.push({ type: "paragraph" })
  }

  return { type: "doc", content: nodes }
}

async function uploadSharedFiles(
  workspaceId: string,
  files: File[]
): Promise<{ attachments: DraftAttachment[]; failedFiles: string[] }> {
  const settled = await Promise.allSettled(
    files.map(async (file) => {
      const attachment = await attachmentsApi.upload(workspaceId, file)
      return {
        id: attachment.id,
        filename: attachment.filename,
        mimeType: attachment.mimeType,
        sizeBytes: attachment.sizeBytes,
      } satisfies DraftAttachment
    })
  )
  const attachments: DraftAttachment[] = []
  const failedFiles: string[] = []
  settled.forEach((result, i) => {
    if (result.status === "fulfilled") attachments.push(result.value)
    else failedFiles.push(files[i].name)
  })
  return { attachments, failedFiles }
}

export async function saveShareToNewMessage(
  workspaceId: string,
  shared: ShareData
): Promise<{ failedFiles: string[] }> {
  const account = getAccountGeneration()
  const content = buildSharedContent(shared.title, shared.text, shared.url)
  const { attachments, failedFiles } = await uploadSharedFiles(workspaceId, shared.files)
  assertSameAccount(account)
  if (!shared.title && !shared.text && !shared.url && attachments.length === 0) return { failedFiles }

  await stashLoadedDraft(workspaceId, NEW_MESSAGE_DRAFT_KEY)
  assertSameAccount(account)
  await upsertLoadedDraft(workspaceId, NEW_MESSAGE_DRAFT_KEY, { contentJson: content, attachments })
  assertSameAccount(account)

  const previousTarget = readDraftTarget(workspaceId)
  writeDraftTarget(workspaceId, "")
  writeDraftType(workspaceId, "message")
  if (isDraftId(previousTarget)) {
    await deleteDraftScratchpad(workspaceId, previousTarget).catch((err: unknown) =>
      console.error("Failed to drop the new scratchpad the stashed draft was headed for", err)
    )
  }
  return { failedFiles }
}
