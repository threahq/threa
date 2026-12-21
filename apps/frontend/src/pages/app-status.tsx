import { useId, useState, type ReactNode } from "react"
import { Link, useParams } from "react-router-dom"
import {
  TriangleAlert,
  BackIcon,
  CircleCheck,
  CircleGauge,
  CloudDownload,
  Download,
  Earth,
  HardDrive,
  Info,
  LoaderCircle,
  MonitorSmartphone,
  RefreshCw,
  Wifi,
  WifiOff,
} from "@/components/icons"
import { SidebarToggle } from "@/components/layout/sidebar-toggle"
import { useIsOnline } from "@/components/layout/connection-status"
import { ThreaLogo } from "@/components/threa-logo"
import { Button } from "@/components/ui/button"
import {
  APP_UPDATE_POLL_INTERVAL_MS,
  currentAppBuiltAt,
  currentAppInstalledAt,
  currentAppVersion,
  useAppUpdate,
  useIsServiceWorkerControlled,
} from "@/hooks/use-app-update"
import { formatFullDateTime, formatTime } from "@/lib/dates"
import { isStandaloneApp } from "@/lib/device"
import { cn } from "@/lib/utils"
import { RULED_ROWS } from "@/components/ui/ruled-rows"

type AppUpdate = ReturnType<typeof useAppUpdate>
type UpdateStatus = Pick<AppUpdate, "phase" | "failure" | "readyVersion" | "readyBuildId">

function hasReadyBuild(status: UpdateStatus): boolean {
  return status.readyBuildId !== null
}

function isActivationFailure(status: UpdateStatus): boolean {
  return (
    status.phase === "failed" && (status.failure === "activation-failed" || status.failure === "activation-timeout")
  )
}

const ACTION_CLASS = "sm:min-w-[11.5rem]"

interface StatusCopy {
  title: string
  description: ReactNode
  icon: typeof CircleGauge
  iconClassName: string
}

function failureCopy(failure: AppUpdate["failure"]): StatusCopy {
  const icon = TriangleAlert
  const iconClassName = "text-destructive"
  if (failure === "download-failed") {
    return {
      title: "Download didn't finish",
      description: "The new build didn't download completely. Threa keeps running the build you have.",
      icon,
      iconClassName,
    }
  }
  if (failure === "activation-failed" || failure === "activation-timeout") {
    return {
      title: "Update didn't start",
      description: "Threa couldn't switch to the downloaded build. The build you have keeps running.",
      icon,
      iconClassName,
    }
  }
  return {
    title: "Couldn't check for updates",
    description: "The update service didn't answer. Threa keeps running the build you have.",
    icon,
    iconClassName,
  }
}

function statusCopy(status: UpdateStatus): StatusCopy {
  const { phase, failure, readyVersion } = status
  if (phase === "applying") {
    return {
      title: "Updating…",
      description: "Switching to the downloaded build. Threa reloads when it takes over.",
      icon: LoaderCircle,
      iconClassName: "animate-spin text-primary",
    }
  }
  if (isActivationFailure(status)) {
    return failureCopy(failure)
  }
  if (hasReadyBuild(status)) {
    return {
      title: "Update ready",
      description: readyVersion ? (
        <>
          Version <span className="font-mono text-foreground">{readyVersion}</span> is downloaded and ready.
        </>
      ) : (
        "A new build is downloaded and ready."
      ),
      icon: Download,
      iconClassName: "text-primary",
    }
  }
  if (phase === "checking") {
    return {
      title: "Checking for updates…",
      description: "Looking for a newer Threa build.",
      icon: LoaderCircle,
      iconClassName: "animate-spin text-primary",
    }
  }
  if (phase === "downloading") {
    return {
      title: "Downloading update…",
      description: "A newer build is downloading in the background. Keep working; Threa asks before switching.",
      icon: CloudDownload,
      iconClassName: "text-primary",
    }
  }
  if (phase === "current") {
    return {
      title: "Up to date",
      description: "You're running the latest available build.",
      icon: CircleCheck,
      iconClassName: "text-primary",
    }
  }
  if (phase === "offline") {
    return {
      title: "Can't check while offline",
      description: "Reconnect, then try the check again.",
      icon: WifiOff,
      iconClassName: "text-muted-foreground",
    }
  }
  if (phase === "unavailable") {
    return {
      title: "No update ready yet",
      description: "Threa has nothing downloaded to switch to. It keeps checking in the background.",
      icon: CircleGauge,
      iconClassName: "text-muted-foreground",
    }
  }
  if (phase === "failed") {
    return failureCopy(failure)
  }
  return {
    title: "Current installation",
    description: "Threa checks for updates automatically. You can also run a check now.",
    icon: CircleGauge,
    iconClassName: "text-primary",
  }
}

function DetailRow({ icon: Icon, label, children }: { icon: typeof Info; label: string; children: ReactNode }) {
  return (
    <div className="flex items-start gap-3 py-3">
      <Icon className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
      <div className="min-w-0 flex-1">
        <p className="text-xs font-medium text-muted-foreground">{label}</p>
        <div className="mt-0.5 text-sm text-foreground">{children}</div>
      </div>
    </div>
  )
}

function DetailSection({ title, note, children }: { title: string; note: string; children: ReactNode }) {
  const headingId = useId()
  return (
    <section aria-labelledby={headingId} className="space-y-2">
      <div>
        <h2 id={headingId} className="text-sm font-semibold">
          {title}
        </h2>
        <p className="text-sm text-muted-foreground">{note}</p>
      </div>
      <div className={RULED_ROWS}>{children}</div>
    </section>
  )
}

function offlineSupportLabel(isControlled: boolean): string {
  if (!("serviceWorker" in navigator)) return "Not supported"
  return isControlled ? "Ready" : "Starting"
}

function UpdateAction({ update }: { update: AppUpdate }) {
  const { phase, check, apply } = update
  if (phase === "applying") {
    return (
      <Button size="lg" disabled aria-busy="true" className={ACTION_CLASS}>
        <LoaderCircle className="animate-spin" />
        Updating…
      </Button>
    )
  }

  if (hasReadyBuild(update)) {
    return (
      <Button size="lg" onClick={() => void apply()} className={ACTION_CLASS}>
        <RefreshCw />
        {isActivationFailure(update) ? "Try again" : "Reload and update"}
      </Button>
    )
  }

  const busy = phase === "checking" || phase === "downloading"
  return (
    <button
      type="button"
      disabled={busy}
      aria-busy={busy || undefined}
      onClick={() => void check()}
      className="inline-flex h-8 items-center gap-1.5 rounded-inline px-1 text-sm font-medium text-foreground underline-offset-4 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:text-muted-foreground disabled:no-underline [@media(pointer:coarse)]:min-h-11"
    >
      {busy ? (
        <LoaderCircle className="h-4 w-4 animate-spin" aria-hidden />
      ) : (
        <RefreshCw className="h-4 w-4" aria-hidden />
      )}
      {phase === "downloading" ? "Downloading…" : "Check for updates"}
    </button>
  )
}

export function AppStatusPage() {
  const { workspaceId } = useParams<{ workspaceId: string }>()
  const isOnline = useIsOnline()
  const isServiceWorkerControlled = useIsServiceWorkerControlled()
  const update = useAppUpdate()
  const [installedAt] = useState(() => currentAppInstalledAt())
  const copy = statusCopy(update)
  const StatusIcon = copy.icon
  const version = currentAppVersion() ?? "Development"
  const builtAtValue = currentAppBuiltAt()
  const builtAt = builtAtValue && !Number.isNaN(Date.parse(builtAtValue)) ? new Date(builtAtValue) : null

  if (!workspaceId) return null

  return (
    <div className="flex h-full flex-col">
      <header className="flex h-12 items-center gap-2 border-b px-4">
        <SidebarToggle location="page" />
        <Button asChild variant="ghost" size="icon-lg">
          <Link to={`/w/${workspaceId}`} aria-label="Back to workspace">
            <BackIcon className="h-4 w-4" />
          </Link>
        </Button>
        <div className="flex items-center gap-2">
          <Info className="h-5 w-5 text-muted-foreground" />
          <h1 className="font-semibold">App status</h1>
        </div>
      </header>

      <main className="flex-1 overflow-auto p-4 sm:p-6">
        <div className="mx-auto max-w-4xl space-y-8">
          <div className="flex flex-col items-center gap-2 border-b border-border pb-10 pt-8 text-center sm:pt-12">
            <ThreaLogo size="xl" className="mb-2" />
            <div className="flex flex-col items-center gap-1" role="status" aria-live="polite">
              <div className="flex items-center gap-2">
                <StatusIcon className={cn("h-4 w-4 shrink-0", copy.iconClassName)} aria-hidden />
                <h2 className="text-base font-semibold">{copy.title}</h2>
              </div>
              <p className="max-w-md text-sm leading-relaxed text-muted-foreground">{copy.description}</p>
            </div>
            <div className="flex flex-wrap justify-center gap-x-6 gap-y-1 text-xs text-muted-foreground">
              <span className="font-mono tabular-nums">Version {version}</span>
              {builtAt && (
                <span>
                  Built <time dateTime={builtAt.toISOString()}>{formatFullDateTime(builtAt)}</time>
                </span>
              )}
              {update.lastCheckedAt && <span>Last checked {formatTime(update.lastCheckedAt)}</span>}
            </div>
            <div className="mt-2">
              <UpdateAction update={update} />
            </div>
          </div>

          <div className="grid gap-8 md:grid-cols-2">
            <DetailSection title="Build details" note="The version currently running on this device.">
              <DetailRow icon={HardDrive} label="Current version">
                <span className="font-mono tabular-nums">{version}</span>
              </DetailRow>
              <DetailRow icon={RefreshCw} label="Updated on this device">
                {installedAt ? (
                  <time dateTime={installedAt.toISOString()}>{formatFullDateTime(installedAt)}</time>
                ) : (
                  "Not available"
                )}
              </DetailRow>
              <DetailRow icon={CloudDownload} label="Build created">
                {builtAt ? (
                  <time dateTime={builtAt.toISOString()}>{formatFullDateTime(builtAt)}</time>
                ) : (
                  "Not available for this build"
                )}
              </DetailRow>
              <DetailRow icon={Earth} label="App host">
                <span className="break-all font-mono text-xs">{window.location.hostname || "Local development"}</span>
              </DetailRow>
            </DetailSection>

            <DetailSection title="Device readiness" note="Local capabilities that keep Threa available.">
              <DetailRow icon={isOnline ? Wifi : WifiOff} label="Connection">
                <span className={cn(!isOnline && "text-muted-foreground")}>{isOnline ? "Online" : "Offline"}</span>
              </DetailRow>
              <DetailRow icon={CloudDownload} label="Offline support">
                {offlineSupportLabel(isServiceWorkerControlled)}
              </DetailRow>
              <DetailRow icon={MonitorSmartphone} label="Running as">
                {isStandaloneApp() ? "Installed app" : "Web browser"}
              </DetailRow>
            </DetailSection>
          </div>

          <p className="text-xs leading-relaxed text-muted-foreground">
            Updates are checked every {APP_UPDATE_POLL_INTERVAL_MS / 60_000} minutes, when Threa returns to the
            foreground, and after reconnecting. A downloaded update stays ready until you reload, online or off.
          </p>
        </div>
      </main>
    </div>
  )
}
