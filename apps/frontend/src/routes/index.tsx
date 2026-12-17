import { useEffect, useRef } from "react"
import {
  createBrowserRouter,
  Navigate,
  Outlet,
  useLocation,
  useNavigate,
  useParams,
  useSearchParams,
} from "react-router-dom"
import { toast } from "sonner"
import { AppToastHost } from "@/components/app-update-toast"
import { ErrorBoundary } from "@/components/error-boundary"
import { FallbackLoader } from "@/components/fallback-loader"
import { attachOverlayHistoryRouter } from "@/components/ui/history-back-close"
import { ApiError, delegationsApi } from "@/api"
import { useSidebar } from "@/contexts"
import { SETTINGS_PARAM } from "@/contexts/settings-context"
import { useLastLocation } from "@/hooks"
import { useAccountScope } from "@/auth"
import { accountHomePath, getLastWorkspaceId } from "@/lib/last-workspace"
import { keepPanelParamReadable } from "@/lib/panel-tabs"
import { PAGE_PANES } from "@/lib/page-panes"
import { APP_LINK_GO_ROUTE, APP_LINK_SCHEME, APP_LINK_WORKSPACE_PARAM, parseAppLinkHref } from "@threahq/types"

const panesPage = async () => ({ Component: (await import("@/pages/panes")).PanesPage })

export const router = createBrowserRouter([
  {
    errorElement: <ErrorBoundary />,
    children: [
      {
        element: <StandaloneLayout />,
        children: [
          {
            path: "/",
            element: <RootRedirect />,
            errorElement: <ErrorBoundary />,
          },
          {
            path: `${APP_LINK_GO_ROUTE}/*`,
            element: <GoRedirect />,
            errorElement: <ErrorBoundary />,
          },
          {
            path: "/login",
            HydrateFallback: FallbackLoader,
            lazy: async () => ({ Component: (await import("@/pages/login")).LoginPage }),
            errorElement: <ErrorBoundary />,
          },
          {
            path: "/workspaces",
            HydrateFallback: FallbackLoader,
            lazy: async () => ({ Component: (await import("@/pages/workspace-select")).WorkspaceSelectPage }),
            errorElement: <ErrorBoundary />,
          },
          {
            path: "/add-account",
            HydrateFallback: FallbackLoader,
            lazy: async () => ({ Component: (await import("@/pages/add-account")).AddAccountPage }),
            errorElement: <ErrorBoundary />,
          },
          {
            path: "/share",
            HydrateFallback: FallbackLoader,
            lazy: async () => ({ Component: (await import("@/pages/share-target")).ShareTargetPage }),
            errorElement: <ErrorBoundary />,
          },
          {
            path: "/join/:token",
            HydrateFallback: FallbackLoader,
            lazy: async () => ({ Component: (await import("@/pages/join")).JoinPage }),
            errorElement: <ErrorBoundary />,
          },
          {
            path: "/connect",
            HydrateFallback: FallbackLoader,
            lazy: async () => ({ Component: (await import("@/pages/connect")).ConnectPage }),
            errorElement: <ErrorBoundary />,
          },
          {
            path: "/connections/:token",
            HydrateFallback: FallbackLoader,
            lazy: async () => ({
              Component: (await import("@/pages/stream-connection-accept")).StreamConnectionAcceptPage,
            }),
            errorElement: <ErrorBoundary />,
          },
          {
            path: "/w/:workspaceId/setup",
            HydrateFallback: FallbackLoader,
            lazy: async () => ({ Component: (await import("@/pages/user-setup")).UserSetupPage }),
            errorElement: <ErrorBoundary />,
          },
        ],
      },
      {
        path: "/w/:workspaceId",
        HydrateFallback: FallbackLoader,
        lazy: async () => ({ Component: (await import("@/pages/workspace-layout")).WorkspaceLayout }),
        errorElement: <ErrorBoundary />,
        children: [
          {
            index: true,
            element: <WorkspaceHome />,
          },
          {
            HydrateFallback: FallbackLoader,
            lazy: panesPage,
            children: [...Object.keys(PAGE_PANES), "/s/:streamId"].map((pattern) => ({ path: pattern.slice(1) })),
          },
          {
            path: "memos/:memoId",
            element: <LegacyMemoRedirect />,
          },
          {
            path: "delegations/:delegationId",
            element: <DelegationRedirect />,
          },
          {
            path: "share",
            HydrateFallback: FallbackLoader,
            lazy: async () => ({ Component: (await import("@/pages/share-receive")).ShareReceivePage }),
          },
          {
            path: "admin/ai-usage",
            HydrateFallback: FallbackLoader,
            lazy: async () => ({ Component: (await import("@/pages/ai-usage-admin")).AIUsageAdminPage }),
          },
          {
            path: "app-status",
            HydrateFallback: FallbackLoader,
            lazy: async () => ({ Component: (await import("@/pages/app-status")).AppStatusPage }),
          },
          {
            path: "settings/personas/:personaId",
            HydrateFallback: FallbackLoader,
            lazy: async () => ({ Component: (await import("@/pages/persona-editor")).PersonaEditorPage }),
          },
        ],
      },
    ],
  },
])

attachOverlayHistoryRouter(router)
keepPanelParamReadable(router)

export function StandaloneLayout() {
  return (
    <>
      <Outlet />
      <AppToastHost />
    </>
  )
}

export function RootRedirect() {
  const { activeWorkosUserId } = useAccountScope()
  return <Navigate to={activeWorkosUserId ? accountHomePath(activeWorkosUserId) : "/workspaces"} replace />
}

export function GoRedirect() {
  const place = useParams()["*"] ?? ""
  const requestedWorkspaceId = useSearchParams()[0].get(APP_LINK_WORKSPACE_PARAM) || null
  const { activeWorkosUserId } = useAccountScope()
  const workspaceId = requestedWorkspaceId ?? (activeWorkosUserId ? getLastWorkspaceId(activeWorkosUserId) : null)
  const home = workspaceId ? `/w/${encodeURIComponent(workspaceId)}` : null
  const destination = parseAppLinkHref(`${APP_LINK_SCHEME}${place}`)
  if (!home || !destination) {
    return <Navigate to={requestedWorkspaceId && home ? home : "/"} replace />
  }
  if (destination.kind === "page") return <Navigate to={`${home}/${destination.page}`} replace />
  return <Navigate to={`${home}?${new URLSearchParams({ [SETTINGS_PARAM]: destination.tab })}`} replace />
}

export function WorkspaceHome() {
  const { workspaceId } = useParams<{ workspaceId: string }>()
  const location = useLocation()
  const { state, togglePinned } = useSidebar()
  const { exactPath, redirectStreamId, boardHref, shouldOpenSidebar } = useLastLocation(workspaceId ?? "")
  const sidebarOpenedRef = useRef(false)

  useEffect(() => {
    if (shouldOpenSidebar && state === "collapsed" && !sidebarOpenedRef.current) {
      sidebarOpenedRef.current = true
      togglePinned()
    }
  }, [shouldOpenSidebar, state, togglePinned])

  if (exactPath && workspaceId && !location.search) {
    return <Navigate to={exactPath} replace />
  }

  if (boardHref && workspaceId) {
    const board = new URL(boardHref, window.location.origin)
    new URLSearchParams(location.search).forEach((value, key) => board.searchParams.set(key, value))
    return <Navigate to={`${board.pathname}${board.search}`} replace />
  }

  if (redirectStreamId && workspaceId) {
    return (
      <Navigate
        to={{
          pathname: `/w/${workspaceId}/s/${redirectStreamId}`,
          search: location.search,
        }}
        replace
      />
    )
  }

  return (
    <div className="flex h-full items-center justify-center text-muted-foreground">
      <p>Select a stream from the sidebar</p>
    </div>
  )
}

export function DelegationRedirect() {
  const { workspaceId, delegationId } = useParams<{ workspaceId: string; delegationId: string }>()
  const navigate = useNavigate()

  useEffect(() => {
    if (!workspaceId || !delegationId) return
    let cancelled = false
    void (async () => {
      try {
        const delegation = await delegationsApi.get(workspaceId, delegationId)
        if (cancelled) return
        const base = `/w/${workspaceId}/s/${delegation.streamId}`
        navigate(delegation.createdEventId ? `${base}?m=${delegation.createdEventId}` : base, { replace: true })
      } catch (error) {
        if (cancelled) return
        toast.error(
          ApiError.isApiError(error) && error.status === 404
            ? "Delegation not found or not accessible"
            : "Couldn't open the delegation"
        )
        navigate(`/w/${workspaceId}`, { replace: true })
      }
    })()
    return () => {
      cancelled = true
    }
  }, [workspaceId, delegationId, navigate])

  if (!workspaceId || !delegationId) {
    return <Navigate to="/workspaces" replace />
  }

  return <FallbackLoader />
}

export function LegacyMemoRedirect() {
  const { workspaceId, memoId } = useParams<{ workspaceId: string; memoId: string }>()
  const location = useLocation()

  if (!workspaceId || !memoId) {
    return <Navigate to="/workspaces" replace />
  }

  const params = new URLSearchParams(location.search)
  params.set("memo", memoId)

  return (
    <Navigate
      to={{
        pathname: `/w/${workspaceId}/memory`,
        search: `?${params.toString()}`,
      }}
      replace
    />
  )
}
