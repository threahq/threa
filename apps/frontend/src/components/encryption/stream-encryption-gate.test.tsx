import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { render, screen } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import * as useWorkspacesModule from "@/hooks/use-workspaces"
import { FAST_KDF_PARAMS, installFakeE2eKeyServer } from "@/test/fake-e2e-keys"
import { lock, resetE2eSessionStoreCache, setupNewKey } from "@/stores/e2e-session-store"
import { clearStreamKeyCache } from "@/lib/crypto/stream-key-cache"
import { E2eUnlockProvider } from "./e2e-unlock-provider"
import { StreamEncryptionGate } from "./stream-encryption-gate"

const USER_ID = "usr_test"
const TIMELINE = "timeline-content"

let wsCounter = 0

function freshWorkspaceId(): string {
  return `ws_test_${++wsCounter}`
}

beforeEach(() => {
  installFakeE2eKeyServer()
  vi.spyOn(useWorkspacesModule, "useWorkspaceUserId").mockReturnValue(USER_ID)
})

afterEach(() => {
  resetE2eSessionStoreCache()
  clearStreamKeyCache()
  vi.restoreAllMocks()
})

function renderGate(workspaceId: string, encrypted: boolean) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={queryClient}>
      <E2eUnlockProvider workspaceId={workspaceId}>
        <StreamEncryptionGate workspaceId={workspaceId} encrypted={encrypted}>
          <div>{TIMELINE}</div>
        </StreamEncryptionGate>
      </E2eUnlockProvider>
    </QueryClientProvider>
  )
}

describe("StreamEncryptionGate", () => {
  it("hides the timeline and shows an unlock page for a locked stream", async () => {
    const ws = freshWorkspaceId()
    await setupNewKey(ws, USER_ID, {
      passphrase: "correct-horse-battery-staple",
      stayUnlocked: false,
      kdfParams: FAST_KDF_PARAMS,
    })
    await lock(ws, USER_ID)

    renderGate(ws, true)

    expect(await screen.findByText("This scratchpad is encrypted")).toBeInTheDocument()
    expect(screen.getByRole("button", { name: /^unlock$/i })).toBeInTheDocument()
    expect(screen.queryByText(TIMELINE)).not.toBeInTheDocument()
  })

  it("shows a setup page (no timeline) when the user has no key yet", async () => {
    const ws = freshWorkspaceId()
    renderGate(ws, true)

    expect(await screen.findByRole("heading", { name: "Set up encryption" })).toBeInTheDocument()
    expect(screen.getByRole("button", { name: /set up encryption/i })).toBeInTheDocument()
    expect(screen.queryByText(TIMELINE)).not.toBeInTheDocument()
  })

  it("opens the unlock modal from the gate's Unlock button", async () => {
    const ws = freshWorkspaceId()
    await setupNewKey(ws, USER_ID, {
      passphrase: "correct-horse-battery-staple",
      stayUnlocked: false,
      kdfParams: FAST_KDF_PARAMS,
    })
    await lock(ws, USER_ID)

    renderGate(ws, true)

    await userEvent.click(await screen.findByRole("button", { name: /^unlock$/i }))
    expect(await screen.findByText("Unlock encrypted scratchpads")).toBeInTheDocument()
  })
})
