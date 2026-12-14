import { beforeEach, describe, expect, it, vi } from "vitest"
import { render, screen, waitFor } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { API_VERSIONS, type BotApiKey } from "@threahq/types"
import { botsApi } from "@/api/bots"
import * as useFormattedDateModule from "@/hooks/use-formatted-date"
import { TooltipProvider } from "@/components/ui/tooltip"
import { BotKeysSection } from "./bot-keys-section"

function makeKey(overrides: Partial<BotApiKey> = {}): BotApiKey {
  return {
    id: "bak_1",
    botId: "bot_1",
    name: "production",
    keyPrefix: "abcd",
    scopes: ["messages:write"],
    apiVersion: null,
    lastUsedAt: null,
    expiresAt: null,
    revokedAt: null,
    createdAt: "2026-07-01T00:00:00.000Z",
    ...overrides,
  }
}

function renderSection(queryClient = new QueryClient()) {
  return render(
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        <BotKeysSection workspaceId="ws_1" botId="bot_1" isArchived={false} />
      </TooltipProvider>
    </QueryClientProvider>
  )
}

beforeEach(() => {
  vi.restoreAllMocks()
  vi.spyOn(useFormattedDateModule, "useFormattedDate").mockReturnValue({
    formatDate: (date: Date) => date.toISOString().slice(0, 10),
    formatTime: (date: Date) => date.toISOString(),
    formatRelative: (date: Date) => date.toISOString(),
    formatDue: (date: Date) => date.toISOString(),
    formatFull: (date: Date) => date.toISOString(),
  })
})

describe("BotKeysSection — duplicate", () => {
  it("mints a new bot key from an existing key's name, scopes, and pin, dropping scopes keys can no longer hold", async () => {
    const olderVersion = API_VERSIONS[0]
    vi.spyOn(botsApi, "listKeys").mockResolvedValue([
      makeKey({ scopes: ["messages:write", "bot-runtime:write", "bots:manage"], apiVersion: olderVersion }),
    ])
    const create = vi
      .spyOn(botsApi, "createKey")
      .mockResolvedValue({ key: makeKey({ id: "bak_2", name: "production (copy)" }), value: "threa_bk_new" })
    const user = userEvent.setup()

    renderSection()

    await user.click(await screen.findByRole("button", { name: "Actions for production" }))
    await user.click(await screen.findByRole("menuitem", { name: "Duplicate" }))

    const nameInput = screen.getByRole("textbox", {
      name: "Key name",
      description: "Not copied, no longer available for keys: Manage bots",
    }) as HTMLInputElement
    expect(nameInput.value).toBe("production (copy)")
    expect({
      admin: screen.queryByRole("heading", { name: "Admin" }),
      personalBots: screen.queryByRole("radiogroup", { name: "Personal bots" }),
    }).toEqual({ admin: null, personalBots: null })

    await user.click(screen.getByRole("button", { name: "Create key" }))

    await waitFor(() =>
      expect(create).toHaveBeenCalledWith("ws_1", "bot_1", {
        name: "production (copy)",
        scopes: ["messages:write", "bot-runtime:write"],
        apiVersion: olderVersion,
      })
    )
    expect(await screen.findByText("New key: production (copy)")).toBeTruthy()
  })
})
