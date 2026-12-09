import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react"
import { toast } from "sonner"
import {
  claimUpload,
  findUploadJob,
  getUploadsVersion,
  releaseUploads,
  removeUpload,
  retryUpload,
  startUpload,
  subscribeUploads,
} from "@/lib/uploads/upload-manager"
import { useBindPersonaAttachment } from "@/hooks/use-personas"

export interface KnowledgeUploadRow {
  jobId: string
  filename: string
  sizeBytes: number
  progress: number
  status: "uploading" | "error"
  error?: string
}

export function usePersonaKnowledgeUploads(workspaceId: string, personaId: string) {
  const [jobIds, setJobIds] = useState<string[]>([])
  const jobIdsRef = useRef<string[]>([])
  const setJobs = useCallback((updater: (prev: string[]) => string[]) => {
    setJobIds((prev) => {
      const next = updater(prev)
      jobIdsRef.current = next
      return next
    })
  }, [])

  useSyncExternalStore(subscribeUploads, getUploadsVersion, getUploadsVersion)

  const bind = useBindPersonaAttachment(workspaceId, personaId)
  const bindMutateRef = useRef(bind.mutate)
  bindMutateRef.current = bind.mutate

  const claimedRef = useRef<Set<string>>(new Set())
  const heldKey = jobIds.join(",")
  useEffect(() => {
    const next = new Set(heldKey ? heldKey.split(",") : [])
    for (const id of next) claimUpload(id)
    const removed = [...claimedRef.current].filter((id) => !next.has(id))
    if (removed.length > 0) releaseUploads(removed)
    claimedRef.current = next
  }, [heldKey])
  useEffect(() => () => releaseUploads([...claimedRef.current]), [])

  const boundAttemptedRef = useRef<Set<string>>(new Set())
  const version = getUploadsVersion()
  useEffect(() => {
    for (const jobId of jobIdsRef.current) {
      const job = findUploadJob(jobId)
      if (!job || job.status !== "uploaded" || !job.attachmentId) continue
      if (boundAttemptedRef.current.has(jobId)) continue
      boundAttemptedRef.current.add(jobId)
      bindMutateRef.current(job.attachmentId, {
        onSuccess: () => setJobs((prev) => prev.filter((id) => id !== jobId)),
        onError: (error: unknown) => {
          toast.error(error instanceof Error ? error.message : "Failed to add file")
          removeUpload(jobId)
          boundAttemptedRef.current.delete(jobId)
          setJobs((prev) => prev.filter((id) => id !== jobId))
        },
      })
    }
  }, [version, setJobs])

  const rows: KnowledgeUploadRow[] = jobIds.flatMap((jobId) => {
    const job = findUploadJob(jobId)
    if (!job || job.status === "uploaded") return []
    return [
      {
        jobId,
        filename: job.filename,
        sizeBytes: job.sizeBytes,
        progress: job.progress,
        status: job.status === "error" ? ("error" as const) : ("uploading" as const),
        error: job.error,
      },
    ]
  })

  const addFiles = useCallback(
    (files: File[]) => {
      if (files.length === 0) return
      const jobs = files.map((file) => startUpload(workspaceId, file))
      setJobs((prev) => [...prev, ...jobs.map((job) => job.jobId)])
    },
    [workspaceId, setJobs]
  )

  const cancel = useCallback(
    (jobId: string) => {
      removeUpload(jobId)
      setJobs((prev) => prev.filter((id) => id !== jobId))
    },
    [setJobs]
  )

  const retry = useCallback((jobId: string) => {
    void retryUpload(jobId)
  }, [])

  return { rows, addFiles, cancel, retry }
}
