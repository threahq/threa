import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { toast } from "sonner"
import { act, render, screen, spyOnExport, waitFor } from "@/test"
import { AuthProvider, useAuth } from "@/auth"
import * as dbModule from "@/db"
import * as diagnosticsModule from "@/lib/connectivity-diagnostics/facade"
import { getAssertedAccount, reportAccountMismatch, setAssertedAccount } from "@/api/account-assertion"

let triggerLogout: () => void
function LogoutProbe() {
  triggerLogout = useAuth().logout
  return null
}

let captureActivateAccount: ReturnType<typeof useAuth>["activateAccount"]

function SessionProbe() {
  const { activeWorkosUserId, user, activateAccount } = useAuth()
  captureActivateAccount = activateAccount
  return (
    <>
      <span data-testid="active">{activeWorkosUserId ?? "unresolved"}</span>
      <span data-testid="identity">{user?.name ?? "unresolved"}</span>
    </>
  )
}

describe("AuthProvider logout", () => {
  const originalLocation = window.location
  const originalServiceWorker = Object.getOwnPropertyDescriptor(navigator, "serviceWorker")

  beforeEach(() => {
    vi.useFakeTimers()

    Object.defineProperty(window, "location", {
      configurable: true,
      writable: true,
      value: { href: "" } as Location,
    })

    // The mount effect calls /api/auth/me; keep it from throwing.
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({ status: 401, ok: false, json: async () => ({}) }) as unknown as Response)
    )

    spyOnExport(dbModule, "clearAllCachedData").mockReturnValue((async () => {}) as typeof dbModule.clearAllCachedData)
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
    Object.defineProperty(window, "location", { configurable: true, value: originalLocation })
    if (originalServiceWorker) {
      Object.defineProperty(navigator, "serviceWorker", originalServiceWorker)
    } else {
      // @ts-expect-error — jsdom has no serviceWorker by default; remove our stub
      delete navigator.serviceWorker
    }
  })

  it("redirects to the logout endpoint even when navigator.serviceWorker.ready never resolves", async () => {
    const suspend = vi.spyOn(diagnosticsModule, "suspendConnectivityDiagnostics")
    // Reproduces the desktop dev failure: an injectManifest module SW stranded
    // in "installing" means navigator.serviceWorker.ready never settles. The
    // push-cleanup step must not be able to block the logout redirect.
    Object.defineProperty(navigator, "serviceWorker", {
      configurable: true,
      value: { ready: new Promise<never>(() => {}) },
    })

    render(
      <AuthProvider>
        <LogoutProbe />
      </AuthProvider>
    )

    await act(async () => {
      triggerLogout()
    })
    expect(suspend).toHaveBeenCalledTimes(1)

    await act(async () => {
      await vi.advanceTimersByTimeAsync(5000)
    })

    expect(window.location.href).toBe("/api/auth/logout")
  })
})

describe("AuthProvider add-account return", () => {
  const originalLocation = window.location

  beforeEach(() => {
    Object.defineProperty(window, "location", {
      configurable: true,
      writable: true,
      value: { pathname: "/workspaces", search: "?accountAdded=1", hash: "", href: "" } as unknown as Location,
    })
    vi.spyOn(window.history, "replaceState").mockImplementation(() => {})
    // This browser was signed in as the *previous* account right up to the
    // redirect, so both its pointer and its cached identity are still here.
    localStorage.setItem("threa-active-account", "workos_prev")
    localStorage.setItem(
      "threa-account-identity:workos_prev",
      JSON.stringify({ id: "workos_prev", email: "prev@example.com", name: "Previous Account" })
    )
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          ({
            status: 200,
            ok: true,
            json: async () => ({ id: "workos_added", email: "added@example.com", name: "Added Account" }),
          }) as unknown as Response
      )
    )
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
    localStorage.clear()
    Object.defineProperty(window, "location", { configurable: true, value: originalLocation })
  })

  it("resolves the added account from the credential instead of the stale active pointer", async () => {
    render(
      <AuthProvider>
        <SessionProbe />
      </AuthProvider>
    )

    // The add changed the session cookie out of band: publishing the stored
    // pointer here would mount the previous account's identity and storage
    // scope under the added account's credential.
    expect(screen.getByTestId("active")).toHaveTextContent("unresolved")
    expect(screen.getByTestId("identity")).toHaveTextContent("unresolved")

    await waitFor(() => {
      expect(screen.getByTestId("active")).toHaveTextContent("workos_added")
    })
    expect(screen.getByTestId("identity")).toHaveTextContent("Added Account")
  })
})

describe("AuthProvider account assertion", () => {
  beforeEach(() => {
    localStorage.setItem("threa-active-account", "workos_a")
    localStorage.setItem(
      "threa-account-identity:workos_a",
      JSON.stringify({ id: "workos_a", email: "a@example.com", name: "Account A" })
    )
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
    setAssertedAccount(null)
    localStorage.clear()
  })

  it("should state the cached account on requests made by the very first render", () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({ status: 200, ok: true, json: async () => ({ id: "workos_a" }) }) as unknown as Response)
    )

    render(
      <AuthProvider>
        <SessionProbe />
      </AuthProvider>
    )

    expect(getAssertedAccount()).toBe("workos_a")
  })

  it("should adopt the account the server names when a refused request reveals this tab is behind", async () => {
    // This tab resolved as A. While it was suspended another tab switched the
    // browser to B, so its next request is refused and it must catch up.
    const identities = [
      { id: "workos_a", email: "a@example.com", name: "Account A" },
      { id: "workos_b", email: "b@example.com", name: "Account B" },
    ]
    let answered = 0
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        const body = identities[Math.min(answered, identities.length - 1)]
        answered += 1
        return { status: 200, ok: true, json: async () => body } as unknown as Response
      })
    )

    render(
      <AuthProvider>
        <SessionProbe />
      </AuthProvider>
    )
    await waitFor(() => expect(screen.getByTestId("active")).toHaveTextContent("workos_a"))

    await act(async () => {
      reportAccountMismatch()
      await Promise.resolve()
    })

    await waitFor(() => expect(screen.getByTestId("active")).toHaveTextContent("workos_b"))
    expect(screen.getByTestId("identity")).toHaveTextContent("Account B")
    expect(getAssertedAccount()).toBe("workos_b")
  })

  it("should not let a stale retry publish over an account activated during the wait", async () => {
    // Two switches in quick succession. The first expectation's retry must not
    // outlive it and resolve on behalf of the second.
    const answers: Record<string, { id: string; email: string; name: string }> = {
      first: { id: "workos_a", email: "a@example.com", name: "Account A" },
      second: { id: "workos_d", email: "d@example.com", name: "Account D" },
    }
    let phase: "first" | "second" = "first"
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({ status: 200, ok: true, json: async () => answers[phase] }) as unknown as Response)
    )
    vi.spyOn(toast, "error").mockImplementation(() => "id")

    render(
      <AuthProvider>
        <SessionProbe />
      </AuthProvider>
    )
    await waitFor(() => expect(screen.getByTestId("active")).toHaveTextContent("workos_a"))

    await act(async () => {
      captureActivateAccount("workos_c")
      await Promise.resolve()
    })
    phase = "second"
    await act(async () => {
      captureActivateAccount("workos_d", { id: "workos_d", email: "d@example.com", name: "Account D" })
      await Promise.resolve()
    })

    await waitFor(() => expect(screen.getByTestId("identity")).toHaveTextContent("Account D"))
    // Long enough for the first expectation's retries to have fired had they
    // survived it — the second switch owns the account now.
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 1600))
    })
    expect({ active: screen.getByTestId("active").textContent, asserted: getAssertedAccount() }).toEqual({
      active: "workos_d",
      asserted: "workos_d",
    })
  })

  it("should publish the server's account when confirmation retries run out", async () => {
    const meCalls = vi.fn(
      async () =>
        ({
          status: 200,
          ok: true,
          json: async () => ({ id: "workos_a", email: "a@example.com", name: "Account A" }),
        }) as unknown as Response
    )
    vi.stubGlobal("fetch", meCalls)
    const toastError = vi.spyOn(toast, "error").mockImplementation(() => "id")

    render(
      <AuthProvider>
        <SessionProbe />
      </AuthProvider>
    )
    await waitFor(() => expect(screen.getByTestId("identity")).toHaveTextContent("Account A"))
    await act(async () => {
      captureActivateAccount("workos_c")
      await Promise.resolve()
    })
    expect(screen.getByTestId("active")).toHaveTextContent("workos_c")

    await waitFor(() => expect(screen.getByTestId("active")).toHaveTextContent("workos_a"), { timeout: 4000 })
    expect({
      asserted: getAssertedAccount(),
      meCalls: meCalls.mock.calls.length,
      toasts: toastError.mock.calls,
    }).toEqual({
      asserted: "workos_a",
      meCalls: 4,
      toasts: [["Couldn't switch accounts. You're still signed in as this one."]],
    })
  })

  it("should stop asserting an account once the session is gone", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({ status: 401, ok: false, json: async () => ({}) }) as unknown as Response)
    )

    render(
      <AuthProvider>
        <SessionProbe />
      </AuthProvider>
    )

    await waitFor(() => expect(getAssertedAccount()).toBeNull())
  })
})
