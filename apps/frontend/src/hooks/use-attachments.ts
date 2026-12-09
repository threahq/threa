import {
  useState,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useSyncExternalStore,
  type ChangeEvent,
  type RefObject,
} from "react"
import { attachmentsApi } from "@/api"
import {
  startUpload,
  waitForReservation,
  removeUpload,
  releaseUploads,
  claimUpload,
  findUploadJob,
  getUploadJobByAttachmentId,
  subscribeUploads,
  getUploadsVersion,
  canRetryUpload,
  type UploadJob,
} from "@/lib/uploads/upload-manager"

interface UploadOptions {
  e2eEnabled?: boolean
}

export interface PendingAttachment {
  id: string
  filename: string
  mimeType: string
  sizeBytes: number
  status: "uploading" | "uploaded" | "error" | "paused"
  error?: string
  progress?: number
  previewUrl?: string
  canRetry?: boolean
}

export interface UploadResult {
  attachment: PendingAttachment
  imageIndex: number | null
  tempId: string
}

export interface UseAttachmentsReturn {
  pendingAttachments: PendingAttachment[]
  getPendingAttachmentsSnapshot: () => PendingAttachment[]
  fileInputRef: RefObject<HTMLInputElement | null>
  handleFileSelect: (e: ChangeEvent<HTMLInputElement>) => void
  uploadFile: (file: File) => Promise<UploadResult>
  removeAttachment: (id: string) => void
  cancelUpload: (id: string) => void
  uploadedIds: string[]
  isUploading: boolean
  isReserving: boolean
  hasFailed: boolean
  clear: () => void
  forget: (attachmentIds: readonly string[]) => void
  restore: (attachments: Array<{ id: string; filename: string; mimeType: string; sizeBytes: number }>) => void
  imageCount: number
}

type HeldEntry =
  | { kind: "job"; jobId: string }
  | { kind: "restored"; id: string; filename: string; mimeType: string; sizeBytes: number }

const CHIP_STATUS_BY_JOB_STATUS: Record<UploadJob["status"], PendingAttachment["status"]> = {
  reserving: "uploading",
  uploading: "uploading",
  uploaded: "uploaded",
  error: "error",
  needs_file: "paused",
}

function jobToPending(job: UploadJob): PendingAttachment {
  return {
    id: job.attachmentId ?? job.jobId,
    filename: job.filename,
    mimeType: job.mimeType,
    sizeBytes: job.sizeBytes,
    status: CHIP_STATUS_BY_JOB_STATUS[job.status],
    error: job.error,
    progress: job.status === "uploaded" ? undefined : job.progress,
    previewUrl: job.previewUrl,
    canRetry: canRetryUpload(job),
  }
}

function computePending(entries: HeldEntry[]): PendingAttachment[] {
  return entries.flatMap((entry) => {
    if (entry.kind === "restored") {
      const resumed = getUploadJobByAttachmentId(entry.id)
      if (resumed) return [jobToPending(resumed)]
      const { kind: _kind, ...facts } = entry
      return [{ ...facts, status: "uploaded" as const }]
    }
    const job = findUploadJob(entry.jobId)
    return job ? [jobToPending(job)] : []
  })
}

export function useAttachments(workspaceId: string, options?: UploadOptions): UseAttachmentsReturn {
  const e2eEnabled = options?.e2eEnabled === true
  const [entries, setEntries] = useState<HeldEntry[]>([])
  const entriesRef = useRef<HeldEntry[]>([])
  const [imageCount, setImageCount] = useState(0)
  const fileInputRef = useRef<HTMLInputElement>(null)

  const updateEntries = useCallback((updater: (prev: HeldEntry[]) => HeldEntry[]) => {
    setEntries((prev) => {
      const next = updater(prev)
      entriesRef.current = next
      return next
    })
  }, [])

  useSyncExternalStore(subscribeUploads, getUploadsVersion, getUploadsVersion)

  const pendingAttachments = useMemo(() => computePending(entries), [entries, getUploadsVersion()])

  const unmountedSnapshotRef = useRef<PendingAttachment[] | null>(null)
  const getPendingAttachmentsSnapshot = useCallback(
    () => unmountedSnapshotRef.current ?? computePending(entriesRef.current),
    []
  )

  const heldJobIdsKey = entries.flatMap((e) => (e.kind === "job" ? [e.jobId] : [])).join(",")
  const claimedJobIdsRef = useRef<Set<string>>(new Set())
  useEffect(() => {
    const next = new Set(heldJobIdsKey ? heldJobIdsKey.split(",") : [])
    for (const id of next) claimUpload(id)
    const removed = [...claimedJobIdsRef.current].filter((id) => !next.has(id))
    if (removed.length > 0) releaseUploads(removed)
    claimedJobIdsRef.current = next
  }, [heldJobIdsKey])
  useEffect(() => {
    unmountedSnapshotRef.current = null
    return () => {
      unmountedSnapshotRef.current = computePending(entriesRef.current)
      releaseUploads([...claimedJobIdsRef.current])
    }
  }, [])

  const handleFileSelect = useCallback(
    (e: ChangeEvent<HTMLInputElement>) => {
      const files = Array.from(e.target.files ?? [])
      if (files.length === 0) return

      e.target.value = ""

      const jobs = files.map((file) => startUpload(workspaceId, file, { e2e: e2eEnabled }))
      updateEntries((prev) => [...prev, ...jobs.map((job) => ({ kind: "job" as const, jobId: job.jobId }))])
    },
    [updateEntries, workspaceId, e2eEnabled]
  )

  const imageCountRef = useRef(imageCount)
  imageCountRef.current = imageCount

  const uploadFile = useCallback(
    async (file: File): Promise<UploadResult> => {
      const isImage = file.type.startsWith("image/")
      let assignedImageIndex: number | null = null

      if (isImage) {
        assignedImageIndex = imageCountRef.current + 1
        imageCountRef.current = assignedImageIndex
        setImageCount(assignedImageIndex)
      }

      const job = startUpload(workspaceId, file, { e2e: e2eEnabled })
      updateEntries((prev) => [...prev, { kind: "job", jobId: job.jobId }])

      const reserved = await waitForReservation(job.jobId)
      return {
        attachment: jobToPending(reserved),
        imageIndex: assignedImageIndex,
        tempId: job.jobId,
      }
    },
    [updateEntries, workspaceId, e2eEnabled]
  )

  const removeAttachment = useCallback(
    (attachmentId: string) => {
      const entry = entriesRef.current.find((e) =>
        e.kind === "job"
          ? e.jobId === attachmentId || findUploadJob(e.jobId)?.attachmentId === attachmentId
          : e.id === attachmentId
      )
      if (!entry) return

      updateEntries((prev) => prev.filter((e) => e !== entry))

      const jobId = entry.kind === "job" ? entry.jobId : getUploadJobByAttachmentId(entry.id)?.jobId
      if (jobId) {
        removeUpload(jobId)
        return
      }
      if (entry.kind === "job") return
      attachmentsApi.delete(workspaceId, entry.id).catch((err) => {
        console.warn("Failed to delete attachment from server:", err)
      })
    },
    [updateEntries, workspaceId]
  )

  const cancelUpload = useCallback(
    (id: string) => {
      const job = findUploadJob(id)
      if (!job || job.status === "uploaded") return
      removeAttachment(id)
    },
    [removeAttachment]
  )

  const forget = useCallback(
    (attachmentIds: readonly string[]) => {
      const gone = new Set(attachmentIds)
      updateEntries((prev) =>
        prev.filter((entry) => {
          const id = entry.kind === "job" ? findUploadJob(entry.jobId)?.attachmentId : entry.id
          return !(id && gone.has(id))
        })
      )
    },
    [updateEntries]
  )

  const clear = useCallback(() => {
    entriesRef.current = []
    setEntries([])
    setImageCount(0)
    imageCountRef.current = 0
  }, [])

  const restore = useCallback(
    (attachments: Array<{ id: string; filename: string; mimeType: string; sizeBytes: number }>) => {
      const restored: HeldEntry[] = attachments.map((a) => {
        const job = claimUpload(a.id)
        return job ? { kind: "job" as const, jobId: job.jobId } : { kind: "restored" as const, ...a }
      })
      const restoredIds = new Set(attachments.map((a) => a.id))
      const restoredJobIds = new Set(restored.flatMap((e) => (e.kind === "job" ? [e.jobId] : [])))
      const kept = entriesRef.current.filter((entry) => {
        if (entry.kind === "restored") return !restoredIds.has(entry.id)
        if (restoredJobIds.has(entry.jobId)) return false
        const jobAttachmentId = findUploadJob(entry.jobId)?.attachmentId
        return jobAttachmentId === null || jobAttachmentId === undefined || !restoredIds.has(jobAttachmentId)
      })
      const next = [...restored, ...kept]
      entriesRef.current = next
      setEntries(next)
      const mergedImageCount = next.filter((entry) => {
        const mimeType = entry.kind === "restored" ? entry.mimeType : findUploadJob(entry.jobId)?.mimeType
        return mimeType?.startsWith("image/") === true
      }).length
      setImageCount(mergedImageCount)
      imageCountRef.current = mergedImageCount
    },
    []
  )

  const uploadedIds = pendingAttachments
    .filter((a) => a.status !== "error" && !a.id.startsWith("temp_"))
    .map((a) => a.id)

  const isUploading = pendingAttachments.some((a) => a.status === "uploading")
  const isReserving = entries.some((e) => e.kind === "job" && findUploadJob(e.jobId)?.status === "reserving")
  const hasFailed = pendingAttachments.some((a) => a.status === "error")

  return {
    pendingAttachments,
    getPendingAttachmentsSnapshot,
    fileInputRef,
    handleFileSelect,
    uploadFile,
    removeAttachment,
    cancelUpload,
    uploadedIds,
    isUploading,
    isReserving,
    hasFailed,
    clear,
    forget,
    restore,
    imageCount,
  }
}
