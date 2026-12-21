import { useEffect, useState } from "react"
import { useRouteError, isRouteErrorResponse, Link } from "react-router-dom"
import { TriangleAlert, LoaderCircle } from "@/components/icons"
import { Button } from "@/components/ui/button"
import { Empty, EmptyHeader, EmptyMedia, EmptyTitle, EmptyDescription, EmptyContent } from "@/components/ui/empty"
import { ErrorDetails } from "./error-details"
import { chunkUrlFromError, isChunkLoadError, runSwRecovery } from "@/lib/sw-recovery"
import { fetchLatestVersion, shouldRecoverForVersion } from "@/hooks/use-app-update"
import { currentAppVersion } from "@/lib/app-build"
import { captureException } from "@/lib/analytics/posthog"

function formatError(error: unknown): string | null {
  if (error instanceof Error) {
    return error.stack ?? error.message
  }
  if (isRouteErrorResponse(error)) {
    const data = typeof error.data === "string" ? error.data : JSON.stringify(error.data, null, 2)
    return `${error.status} ${error.statusText}\n${data}`
  }
  if (error != null) {
    try {
      return JSON.stringify(error, null, 2)
    } catch {
      return String(error)
    }
  }
  return null
}

export function ErrorBoundary() {
  const error = useRouteError()
  const chunkLoadFailed = isChunkLoadError(error)

  useEffect(() => {
    if (error !== undefined) captureException(error)
  }, [error])

  const [chunkRecovery, setChunkRecovery] = useState<"checking" | "reloading" | "declined_unverified" | "declined_cap">(
    "checking"
  )

  useEffect(() => {
    if (!chunkLoadFailed) return
    let cancelled = false
    void (async () => {
      const latest = await fetchLatestVersion()
      if (cancelled) return
      if (!shouldRecoverForVersion(currentAppVersion(), latest)) {
        setChunkRecovery("declined_unverified")
        return
      }
      setChunkRecovery("reloading")
      const triggered = await runSwRecovery()
      if (!cancelled && !triggered) setChunkRecovery("declined_cap")
    })()
    return () => {
      cancelled = true
    }
  }, [chunkLoadFailed])

  let title = "Something Went Wrong"
  let description = "The labyrinth has shifted unexpectedly. We encountered an error while navigating your path."

  if (isRouteErrorResponse(error)) {
    if (error.status === 404) {
      title = "Path Not Found"
      description = "The thread you seek does not exist in this labyrinth."
    } else if (error.status === 403) {
      title = "Access Denied"
      description = "The gates to this part of the labyrinth are sealed."
    }
  } else if (chunkLoadFailed && chunkRecovery === "declined_cap") {
    title = "Update needed"
    description =
      "Part of Threa couldn't load after reloading. Clearing the cache will require downloading the app again."
  }

  const handleReload = () => {
    window.location.reload()
  }

  const handleHardReload = () => {
    const bustUrl = chunkUrlFromError(error)
    void runSwRecovery({ force: true, bustUrls: bustUrl ? [bustUrl] : undefined })
  }

  const errorText = formatError(error)

  if (chunkLoadFailed && (chunkRecovery === "checking" || chunkRecovery === "reloading")) {
    return (
      <div className="flex h-screen w-full items-center justify-center bg-background p-4">
        <Empty className="border-0 max-w-md w-full">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <LoaderCircle className="animate-spin" />
            </EmptyMedia>
            <EmptyTitle>Reloading Threa</EmptyTitle>
            <EmptyDescription>Part of the app didn't load. Trying again…</EmptyDescription>
          </EmptyHeader>
        </Empty>
      </div>
    )
  }

  return (
    <div className="flex h-screen w-full items-center justify-center bg-background p-4">
      <Empty className="border-0 max-w-md w-full">
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <TriangleAlert />
          </EmptyMedia>
          <EmptyTitle>{title}</EmptyTitle>
          <EmptyDescription>{description}</EmptyDescription>
        </EmptyHeader>
        <EmptyContent>
          <div className="flex flex-wrap justify-center gap-2">
            <Button size="lg" onClick={handleReload}>
              Try Again
            </Button>
            <Button size="lg" variant="outline" asChild>
              <Link to="/workspaces">Back to Workspaces</Link>
            </Button>
            <Button size="lg" variant="ghost" onClick={handleHardReload}>
              Clear cache &amp; reload
            </Button>
          </div>
          {errorText && <ErrorDetails text={errorText} />}
        </EmptyContent>
      </Empty>
    </div>
  )
}
