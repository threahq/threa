import { useEffect, useRef } from "react"
import { toast } from "@/lib/sonner-module"
import { Toaster } from "@/components/ui/sonner"
import { useAppUpdate } from "@/hooks/use-app-update"
import { StorageUpgradeLock } from "@/components/storage-upgrade-lock"

const TOAST_ID = "app-update"

type NoticeState = "ready" | "applying" | "failed"

type LiveNotice = { state: NoticeState; buildId: string } | null

type NoticeOptions = NonNullable<Parameters<typeof toast>[1]> & { type?: undefined }

declare const __E2E_BUILD__: boolean

export function AppUpdateNotifier() {
  const { phase, failure, readyBuildId, dismissedBuildId, apply, dismissNotice } = useAppUpdate()
  const liveNoticeRef = useRef<LiveNotice>(null)
  const applyRef = useRef(apply)
  applyRef.current = apply
  const dismissNoticeRef = useRef(dismissNotice)
  dismissNoticeRef.current = dismissNotice

  useEffect(() => {
    if (typeof __E2E_BUILD__ === "boolean" && __E2E_BUILD__) return

    const runApply = (event: { preventDefault: () => void }) => {
      event.preventDefault()
      void applyRef.current()
    }

    const announce = (state: NoticeState, buildId: string, present: (options: NoticeOptions) => void) => {
      const notice: LiveNotice = { state, buildId }
      const options: NoticeOptions = {
        id: TOAST_ID,
        type: undefined,
        description: undefined,
        action: undefined,
        dismissible: true,
        duration: Infinity,
        onDismiss: () => {
          if (liveNoticeRef.current !== notice) return
          liveNoticeRef.current = null
          dismissNoticeRef.current(buildId)
        },
      }
      liveNoticeRef.current = notice
      present(options)
    }

    if (readyBuildId === null || readyBuildId === dismissedBuildId) {
      if (liveNoticeRef.current === null) return
      liveNoticeRef.current = null
      toast.dismiss(TOAST_ID)
      return
    }

    const live = liveNoticeRef.current?.buildId === readyBuildId ? liveNoticeRef.current.state : null

    if (phase === "applying") {
      if (live === "applying") return
      announce("applying", readyBuildId, (options) =>
        toast.loading("Updating Threa…", { ...options, dismissible: false })
      )
      return
    }

    if (phase === "failed" && (failure === "activation-failed" || failure === "activation-timeout")) {
      if (live === "failed") return
      announce("failed", readyBuildId, (options) =>
        toast.error("Threa couldn't finish updating", {
          ...options,
          description: "The build you have keeps running.",
          action: { label: "Try again", onClick: runApply },
        })
      )
      return
    }

    if (live === "ready") return
    announce("ready", readyBuildId, (options) =>
      toast("A new version of Threa is ready", { ...options, action: { label: "Reload", onClick: runApply } })
    )
  }, [phase, failure, readyBuildId, dismissedBuildId])

  return null
}

export function AppToastHost() {
  return (
    <>
      <Toaster />
      <AppUpdateNotifier />
      <StorageUpgradeLock />
    </>
  )
}
