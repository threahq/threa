import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { fireEvent, render, screen } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { toast } from "sonner"
import type { User } from "@threahq/types"
import * as authModule from "@/auth"
import * as contextsModule from "@/contexts"
import * as hooksModule from "@/hooks"
import * as mobileModule from "@/hooks/use-mobile"
import * as emojiModule from "@/hooks/use-workspace-emoji"
import * as workScheduleModule from "@/hooks/use-work-schedule"
import * as workspaceStoreModule from "@/stores/workspace-store"
import { createMockUser } from "@/test/fixtures/users"
import { StatusPicker } from "./status-picker"

const ME = createMockUser({ id: "member_me", workosUserId: "workos_me", statusText: "Lunch" })

let users: User[] = [ME]
const setStatus = vi.fn()

function picker(queryClient: QueryClient) {
  return (
    <QueryClientProvider client={queryClient}>
      <StatusPicker workspaceId="workspace_1" open onOpenChange={vi.fn()} />
    </QueryClientProvider>
  )
}

describe("StatusPicker", () => {
  beforeEach(() => {
    users = [ME]
    setStatus.mockReset().mockResolvedValue(undefined)
    vi.spyOn(mobileModule, "useIsMobile").mockReturnValue(false)
    vi.spyOn(authModule, "useAuth").mockReturnValue({
      user: { id: "workos_me" },
    } as unknown as ReturnType<typeof authModule.useAuth>)
    vi.spyOn(workspaceStoreModule, "useWorkspaceUsers").mockImplementation(
      () => users as ReturnType<typeof workspaceStoreModule.useWorkspaceUsers>
    )
    vi.spyOn(emojiModule, "useWorkspaceEmoji").mockReturnValue({
      toShortcode: (glyph: string) => glyph,
      toEmoji: (shortcode: string) => shortcode,
      getEmoji: () => undefined,
    } as unknown as ReturnType<typeof emojiModule.useWorkspaceEmoji>)
    vi.spyOn(workScheduleModule, "useEffectiveWorkSchedule").mockReturnValue(
      null as unknown as ReturnType<typeof workScheduleModule.useEffectiveWorkSchedule>
    )
    vi.spyOn(contextsModule, "usePreferencesOptional").mockReturnValue(null)
    vi.spyOn(hooksModule, "useSetStatus").mockReturnValue({
      mutateAsync: setStatus,
      isPending: false,
    } as unknown as ReturnType<typeof hooksModule.useSetStatus>)
    vi.spyOn(hooksModule, "useClearStatus").mockReturnValue({
      mutateAsync: vi.fn(),
      isPending: false,
    } as unknown as ReturnType<typeof hooksModule.useClearStatus>)
  })

  afterEach(() => vi.restoreAllMocks())

  it("should keep the typed status when workspace users update while open", () => {
    const queryClient = new QueryClient()
    const { rerender } = render(picker(queryClient))
    const input = screen.getByPlaceholderText("What's your status?")
    fireEvent.change(input, { target: { value: "Heads down" } })

    users = [{ ...ME, statusText: "Lunch" }]
    rerender(picker(queryClient))

    expect(input).toHaveValue("Heads down")
  })

  it("should not set a status when the custom date or time is invalid", async () => {
    const toastError = vi.spyOn(toast, "error").mockReturnValue("toast")
    const user = userEvent.setup()
    render(picker(new QueryClient()))

    await user.click(screen.getByRole("combobox", { name: "Clear after" }))
    await user.click(await screen.findByRole("option", { name: "Custom time…" }))
    fireEvent.change(screen.getByLabelText("Date"), { target: { value: "" } })
    await user.click(screen.getByRole("button", { name: "Set status" }))

    expect({ setStatus: setStatus.mock.calls, toasts: toastError.mock.calls }).toEqual({
      setStatus: [],
      toasts: [["Pick a valid custom date and time"]],
    })
  })
})
