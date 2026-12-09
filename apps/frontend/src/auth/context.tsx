import { createContext, useCallback, useEffect, useRef, useState, type ReactNode } from "react"
import { toast } from "sonner"
import { API_BASE } from "@/api/client"
import { setAssertedAccount, subscribeAccountMismatch } from "@/api/account-assertion"
import { clearAllCachedData } from "@/db"
import {
  clearAllCachedIdentities,
  clearCachedIdentity,
  getActiveAccountId,
  getCachedIdentity,
  setActiveAccountId,
  setCachedIdentity,
} from "@/lib/cached-user"
import { clearAllLastWorkspaceIds, clearLastWorkspaceId } from "@/lib/last-workspace"
import { PUSH_BOOTSTRAP_CACHE } from "@/lib/sw-bootstrap-prefetch"
import { suspendConnectivityDiagnostics } from "@/lib/connectivity-diagnostics/facade"
import { stopAnalytics } from "@/lib/analytics/posthog"
import type { AuthState, User } from "./types"

declare global {
  interface Window {
    __eagerAuthPromise?: Promise<User | null>
  }
}

interface AuthContextValue extends AuthState {
  activeWorkosUserId: string | null
  login: (redirectTo?: string, opts?: { intent?: "add" }) => void
  logout: (opts?: { scope?: "current" | "all" }) => void
  activateAccount: (workosUserId: string, identity?: User | null) => void
  refetch: () => Promise<void>
}

const ACCOUNT_ERROR_PARAM = "accountError"
const MAX_ACCOUNTS_REACHED = "MAX_ACCOUNTS_REACHED"

const ACCOUNT_ADDED_PARAM = "accountAdded"

const PUSH_CLEANUP_TIMEOUT_MS = 2000

const AUTH_REVALIDATE_TIMEOUT_MS = 15000

const ACCOUNT_CONFIRM_RETRY_MS = 600
const ACCOUNT_CONFIRM_ATTEMPTS = 2

function isAccountAddedReturn(): boolean {
  return new URLSearchParams(window.location.search).get(ACCOUNT_ADDED_PARAM) === "1"
}

export const AuthContext = createContext<AuthContextValue | null>(null)

interface AuthProviderProps {
  children: ReactNode
}

interface AccountSession extends AuthState {
  activeWorkosUserId: string | null
}

export function AuthProvider({ children }: AuthProviderProps) {
  const [state, setState] = useState<AccountSession>(() => {
    if (isAccountAddedReturn()) {
      setAssertedAccount(null)
      return { activeWorkosUserId: null, user: null, loading: true, error: null }
    }
    const activeWorkosUserId = getActiveAccountId()
    const user = activeWorkosUserId ? getCachedIdentity(activeWorkosUserId) : null
    setAssertedAccount(activeWorkosUserId)
    return { activeWorkosUserId, user, loading: !user, error: null }
  })

  const publishSession = useCallback((session: AccountSession) => {
    setAssertedAccount(session.activeWorkosUserId)
    setState(session)
  }, [])

  const generationRef = useRef(0)
  const expectedIdRef = useRef<string | null>(null)
  const activeIdRef = useRef<string | null>(state.activeWorkosUserId)
  activeIdRef.current = state.activeWorkosUserId

  const confirmAttemptsRef = useRef(0)
  const confirmTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const clearConfirmRetry = useCallback(() => {
    if (confirmTimerRef.current) clearTimeout(confirmTimerRef.current)
    confirmTimerRef.current = null
  }, [])
  useEffect(() => clearConfirmRetry, [clearConfirmRetry])

  const fetchUser = useCallback(
    async (opts?: { authoritative?: boolean }) => {
      const generation = generationRef.current

      const onUnauthenticated = () => {
        const active = activeIdRef.current
        if (active) clearCachedIdentity(active)
        clearConfirmRetry()
        confirmAttemptsRef.current = 0
        expectedIdRef.current = null
        publishSession({ activeWorkosUserId: null, user: null, loading: false, error: null })
      }
      const onRevalidateFailure = (message: string) => {
        const active = activeIdRef.current
        const user = active ? getCachedIdentity(active) : null
        publishSession({
          activeWorkosUserId: active,
          user,
          loading: false,
          error: user ? null : message,
        })
      }
      const onResolved = (user: User) => {
        setCachedIdentity(user)
        const expected = expectedIdRef.current
        if (!opts?.authoritative && expected && expected !== user.id) {
          if (confirmAttemptsRef.current < ACCOUNT_CONFIRM_ATTEMPTS) {
            confirmAttemptsRef.current += 1
            clearConfirmRetry()
            confirmTimerRef.current = setTimeout(() => {
              confirmTimerRef.current = null
              if (expectedIdRef.current !== expected) return
              void fetchUserRef.current?.()
            }, ACCOUNT_CONFIRM_RETRY_MS)
            return
          }
          toast.error("Couldn't switch accounts. You're still signed in as this one.")
        }
        clearConfirmRetry()
        confirmAttemptsRef.current = 0
        expectedIdRef.current = null
        setActiveAccountId(user.id)
        publishSession({ activeWorkosUserId: user.id, user, loading: false, error: null })
      }
      const isStale = () => generationRef.current !== generation

      try {
        const eagerPromise = window.__eagerAuthPromise
        if (eagerPromise) {
          window.__eagerAuthPromise = undefined
          try {
            const user = await eagerPromise
            if (isStale()) return
            if (user) {
              onResolved(user)
            } else {
              onUnauthenticated()
            }
            return
          } catch {}
        }

        const controller = new AbortController()
        const timeout = setTimeout(() => controller.abort(), AUTH_REVALIDATE_TIMEOUT_MS)
        let res: Response
        try {
          res = await fetch(`${API_BASE}/api/auth/me`, {
            credentials: "include",
            signal: controller.signal,
          })
        } finally {
          clearTimeout(timeout)
        }

        if (isStale()) return

        if (res.status === 401) {
          onUnauthenticated()
          return
        }

        if (!res.ok) {
          throw new Error("Failed to fetch user")
        }

        const user: User = await res.json()
        if (isStale()) return
        onResolved(user)
      } catch (err) {
        if (isStale()) return
        onRevalidateFailure(err instanceof Error ? err.message : "Unknown error")
      }
    },
    [publishSession, clearConfirmRetry]
  )

  const fetchUserRef = useRef<typeof fetchUser | null>(null)
  fetchUserRef.current = fetchUser

  useEffect(() => {
    fetchUser()
  }, [fetchUser])

  const revalidatingRef = useRef(false)
  useEffect(
    () =>
      subscribeAccountMismatch(() => {
        if (revalidatingRef.current) return
        revalidatingRef.current = true
        void fetchUser({ authoritative: true }).finally(() => {
          revalidatingRef.current = false
        })
      }),
    [fetchUser]
  )

  const activateAccount = useCallback(
    (workosUserId: string, identity?: User | null) => {
      generationRef.current += 1
      clearConfirmRetry()
      confirmAttemptsRef.current = 0
      expectedIdRef.current = workosUserId
      const hint = identity && identity.id === workosUserId ? identity : null
      const known = hint ?? getCachedIdentity(workosUserId)
      if (hint) setCachedIdentity(hint)
      setActiveAccountId(workosUserId)
      publishSession({ activeWorkosUserId: workosUserId, user: known, loading: !known, error: null })
      void fetchUser()
    },
    [fetchUser, clearConfirmRetry]
  )

  useEffect(() => {
    const params = new URLSearchParams(window.location.search)
    let changed = false

    if (params.get(ACCOUNT_ERROR_PARAM) === MAX_ACCOUNTS_REACHED) {
      toast.error("You're signed in to the maximum number of accounts. Remove one to add another.")
      params.delete(ACCOUNT_ERROR_PARAM)
      changed = true
    }

    if (params.get(ACCOUNT_ADDED_PARAM) === "1") {
      params.delete(ACCOUNT_ADDED_PARAM)
      changed = true
    }

    if (!changed) return
    const query = params.toString()
    window.history.replaceState(
      null,
      "",
      `${window.location.pathname}${query ? `?${query}` : ""}${window.location.hash}`
    )
  }, [])

  const login = useCallback((redirectTo?: string, opts?: { intent?: "add" }) => {
    if (opts?.intent === "add") {
      const query = new URLSearchParams()
      if (redirectTo) query.set("redirect_to", redirectTo)
      const qs = query.toString()
      window.location.href = `/add-account${qs ? `?${qs}` : ""}`
      return
    }
    const query = new URLSearchParams()
    if (redirectTo) query.set("redirect_to", redirectTo)
    const qs = query.toString()
    window.location.href = `${API_BASE}/api/auth/login${qs ? `?${qs}` : ""}`
  }, [])

  const logout = useCallback(async (opts?: { scope?: "current" | "all" }) => {
    const scope = opts?.scope ?? "all"
    suspendConnectivityDiagnostics()
    stopAnalytics()
    const pushCleanup = (async () => {
      const registration = await navigator.serviceWorker?.ready
      const subscription = await registration?.pushManager.getSubscription()
      if (subscription) {
        await fetch(`${API_BASE}/api/push/cleanup-endpoint`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          credentials: "include",
          body: JSON.stringify({ endpoint: subscription.endpoint }),
        }).catch(() => {})
        await subscription.unsubscribe()
      }
    })()
    await Promise.race([
      pushCleanup,
      new Promise<void>((resolve) => setTimeout(resolve, PUSH_CLEANUP_TIMEOUT_MS)),
    ]).catch(() => {})
    const active = activeIdRef.current
    if (scope === "current") {
      if (active) {
        clearCachedIdentity(active)
        clearLastWorkspaceId(active)
      }
    } else {
      clearAllCachedIdentities()
      clearAllLastWorkspaceIds()
    }
    await clearAllCachedData().catch(() => {})
    if (typeof caches !== "undefined") await caches.delete(PUSH_BOOTSTRAP_CACHE).catch(() => {})
    window.location.href =
      scope === "current" ? `${API_BASE}/api/auth/logout?scope=current` : `${API_BASE}/api/auth/logout`
  }, [])

  const value: AuthContextValue = {
    ...state,
    login,
    logout,
    activateAccount,
    refetch: fetchUser,
  }

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>
}
