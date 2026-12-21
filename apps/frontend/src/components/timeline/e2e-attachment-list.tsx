import { useState, useSyncExternalStore } from "react"
import { toast } from "sonner"
import { Download, FileLock, LoaderCircle } from "@/components/icons"
import { isAudioAttachment, type AttachmentSummary } from "@threahq/types"
import { type AttachmentRef } from "@/lib/crypto/attachment-crypto"
import { MetaLine } from "@/components/ui/meta-line"
import { getCachedAttachmentBytes, requestAttachmentBytes } from "@/lib/crypto/attachment-cache"
import { AudioPlayer } from "@/components/media-player/audio-player"
import { fetchAndDecryptAttachment, useDecryptedAttachment } from "@/hooks/use-decrypted-attachment"
import { downloadBlob } from "@/lib/image-utils"
import { Button } from "@/components/ui/button"
import { subscribeUploads, getUploadsVersion } from "@/lib/uploads/upload-manager"
import { resolveUploadChip, PendingAttachmentChip } from "./attachment-list"
import { PillProgressBar } from "@/components/composer/attachment-pill"
import { Surface } from "@/components/ui/surface"

const PREFIX = "🔒 "

function E2ePendingImageBox({
  state,
  progress,
  filename,
}: {
  state: "uploading" | "scanning"
  progress?: number
  filename: string
}) {
  return (
    <Surface kind="raised" className="relative flex h-40 w-full max-w-sm items-center justify-center overflow-hidden">
      <div className="flex flex-col items-center gap-1 px-2 text-center">
        <LoaderCircle className="h-4 w-4 animate-spin text-muted-foreground" />
        <span className="text-[11px] text-muted-foreground">{state === "scanning" ? "Scanning…" : "Uploading…"}</span>
      </div>
      {state === "uploading" && typeof progress === "number" && progress < 1 && (
        <PillProgressBar progress={progress} label={filename} />
      )}
    </Surface>
  )
}

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

function E2eImageAttachment({ workspaceId, attachmentRef }: { workspaceId: string; attachmentRef: AttachmentRef }) {
  const decrypted = useDecryptedAttachment(workspaceId, attachmentRef)

  if (decrypted.status === "failed")
    return <E2eFileAttachment workspaceId={workspaceId} attachmentRef={attachmentRef} />
  if (decrypted.status === "pending") {
    return (
      <Surface kind="raised" className="flex h-40 w-full max-w-sm items-center justify-center">
        <LoaderCircle className="h-5 w-5 animate-spin text-muted-foreground" aria-label="Decrypting attachment" />
      </Surface>
    )
  }
  return (
    <img
      src={decrypted.url}
      alt={attachmentRef.filename}
      className="max-h-80 max-w-sm rounded-surface border object-contain"
      title={`${PREFIX}${attachmentRef.filename}`}
    />
  )
}

async function decryptedBytes(workspaceId: string, attachmentRef: AttachmentRef): Promise<Blob> {
  const entry = await requestAttachmentBytes(attachmentRef.attachmentId, () =>
    fetchAndDecryptAttachment(workspaceId, attachmentRef)
  )
  if (!entry.value) throw new Error("decrypt failed")
  return entry.value
}

async function downloadDecrypted(workspaceId: string, attachmentRef: AttachmentRef): Promise<void> {
  try {
    downloadBlob(await decryptedBytes(workspaceId, attachmentRef), attachmentRef.filename)
  } catch {
    toast.error("Couldn't decrypt this attachment")
  }
}

function E2eAudioAttachment({ workspaceId, attachmentRef }: { workspaceId: string; attachmentRef: AttachmentRef }) {
  const resolveSrc = () => {
    const cached = getCachedAttachmentBytes(attachmentRef.attachmentId)?.value
    if (cached) return URL.createObjectURL(cached)
    return decryptedBytes(workspaceId, attachmentRef).then((blob) => URL.createObjectURL(blob))
  }
  return (
    <AudioPlayer
      trackKey={attachmentRef.attachmentId}
      filename={attachmentRef.filename}
      sizeBytes={attachmentRef.sizeBytes}
      resolveSrc={resolveSrc}
      onDownload={() => downloadDecrypted(workspaceId, attachmentRef)}
    />
  )
}

function E2eFileAttachment({ workspaceId, attachmentRef }: { workspaceId: string; attachmentRef: AttachmentRef }) {
  const [busy, setBusy] = useState(false)

  const handleDownload = async () => {
    if (busy) return
    setBusy(true)
    try {
      await downloadDecrypted(workspaceId, attachmentRef)
    } finally {
      setBusy(false)
    }
  }

  return (
    <Surface kind="raised" className="flex max-w-sm items-center gap-2 px-3 py-2 text-sm">
      <FileLock className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
      <div className="min-w-0 flex-1">
        <p className="truncate font-medium">{attachmentRef.filename}</p>
        <MetaLine
          className="flex text-xs text-muted-foreground"
          parts={[formatSize(attachmentRef.sizeBytes), "encrypted"]}
        />
      </div>
      <Button variant="outline" size="sm" className="shrink-0 gap-1 px-2" disabled={busy} onClick={handleDownload}>
        {busy ? <LoaderCircle className="h-3.5 w-3.5 animate-spin" /> : <Download className="h-3.5 w-3.5" />}
        {busy ? "Decrypting…" : "Download"}
      </Button>
    </Surface>
  )
}

export function E2eAttachmentList({
  workspaceId,
  refs,
  attachments,
}: {
  workspaceId: string
  refs: AttachmentRef[]
  attachments?: AttachmentSummary[]
}) {
  useSyncExternalStore(subscribeUploads, getUploadsVersion, getUploadsVersion)
  if (refs.length === 0) return null
  const summaryById = new Map((attachments ?? []).map((a) => [a.id, a]))
  return (
    <div className="mt-2 flex flex-col gap-2">
      {refs.map((ref) => {
        const summary = summaryById.get(ref.attachmentId)
        const chip = resolveUploadChip(
          summary ?? { id: ref.attachmentId, filename: ref.filename, mimeType: ref.mimeType, sizeBytes: ref.sizeBytes }
        )
        if (chip) {
          if ((chip.state === "uploading" || chip.state === "scanning") && ref.mimeType.startsWith("image/")) {
            return (
              <E2ePendingImageBox
                key={ref.attachmentId}
                state={chip.state}
                progress={chip.progress}
                filename={ref.filename}
              />
            )
          }
          return (
            <div key={ref.attachmentId} className="flex flex-wrap gap-2">
              <PendingAttachmentChip {...chip} attachment={{ ...chip.attachment, filename: ref.filename }} />
            </div>
          )
        }
        if (ref.mimeType.startsWith("image/")) {
          return <E2eImageAttachment key={ref.attachmentId} workspaceId={workspaceId} attachmentRef={ref} />
        }
        if (isAudioAttachment(ref.mimeType, ref.filename)) {
          return <E2eAudioAttachment key={ref.attachmentId} workspaceId={workspaceId} attachmentRef={ref} />
        }
        return <E2eFileAttachment key={ref.attachmentId} workspaceId={workspaceId} attachmentRef={ref} />
      })}
    </div>
  )
}
