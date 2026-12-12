import { useCallback } from "react"
import { getActiveDb, type AccountWriteContext } from "@/db"
import { getAccountGeneration } from "@/db/event-writes"
import type { DraftAttachment } from "@/db/database"
import { CompanionModes, type JSONContent } from "@threahq/types"
import { generateDraftId, newScratchpadAgent } from "@/hooks/use-draft-scratchpads"
import { getDraftMessageKey, upsertLoadedDraft } from "@/hooks/use-draft-message"
import { attachmentsApi } from "@/api/attachments"
import { upsertDraftScratchpadInCache } from "@/stores/draft-store"

export interface ShareData {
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

function captureAccount(): AccountWriteContext {
  return { generation: getAccountGeneration(), database: getActiveDb() }
}

function assertSameAccount(account: AccountWriteContext): void {
  if (getAccountGeneration() !== account.generation) throw new ShareAccountChangedError()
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

async function uploadSharedFiles(workspaceId: string, files: File[]): Promise<DraftAttachment[]> {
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
  return settled
    .filter((r): r is PromiseFulfilledResult<DraftAttachment> => r.status === "fulfilled")
    .map((r) => r.value)
}

export function useShareTarget() {
  const createShareDraft = useCallback(
    async (workspaceId: string, shared: ShareData): Promise<{ draftId: string; path: string }> => {
      const account = captureAccount()
      const draftId = generateDraftId()
      const content = buildSharedContent(shared.title, shared.text, shared.url)
      const attachments = shared.files.length > 0 ? await uploadSharedFiles(workspaceId, shared.files) : undefined
      assertSameAccount(account)
      const agent = await newScratchpadAgent(account.database, workspaceId, CompanionModes.ON)
      assertSameAccount(account)

      const scratchpad = {
        id: draftId,
        workspaceId,
        displayName: shared.title || null,
        ...agent,
        createdAt: Date.now(),
      }

      await account.database.draftScratchpads.add(scratchpad)
      assertSameAccount(account)
      upsertDraftScratchpadInCache(workspaceId, scratchpad)

      await upsertLoadedDraft(workspaceId, getDraftMessageKey({ type: "stream", streamId: draftId }), {
        contentJson: content,
        attachments: attachments ?? [],
      })

      return { draftId, path: `/w/${workspaceId}/s/${draftId}` }
    },
    []
  )

  const saveShareContent = useCallback(
    async (workspaceId: string, streamId: string, shared: ShareData): Promise<void> => {
      const account = captureAccount()
      const content = buildSharedContent(shared.title, shared.text, shared.url)
      const uploadedAttachments = shared.files.length > 0 ? await uploadSharedFiles(workspaceId, shared.files) : []
      assertSameAccount(account)

      const scope = getDraftMessageKey({ type: "stream", streamId })
      const loadedId = (await account.database.composerLoaded.get([workspaceId, scope]))?.draftId ?? null
      const existing = loadedId ? await account.database.drafts.get(loadedId) : undefined
      assertSameAccount(account)
      const mergedAttachments = [...(existing?.attachments ?? []), ...uploadedAttachments]
      await upsertLoadedDraft(workspaceId, scope, {
        contentJson: content,
        attachments: mergedAttachments,
        contextRefs: existing?.contextRefs,
      })
    },
    []
  )

  return { createShareDraft, saveShareContent }
}
