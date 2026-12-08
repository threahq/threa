import { describe, expect, it, vi } from "vitest"
import { render, screen } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { MemoryRouter } from "react-router-dom"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import * as memosModule from "@/hooks/use-memos"
import { TOOL_EFFECT_KINDS, type AgentToolEffect } from "@threahq/types"
import { resolveEffectPath, EffectRow } from "./effect-links"

const ctx = {
  workspaceId: "ws_1",
  getSettingsUrl: (tab?: string, setting?: string) => `?settings=${tab}&setting=${setting}`,
}

function effect(partial: Partial<AgentToolEffect> & Pick<AgentToolEffect, "kind">): AgentToolEffect {
  return partial as AgentToolEffect
}

describe("resolveEffectPath", () => {
  it("resolves every kind to its expected path or null", () => {
    const resolved = TOOL_EFFECT_KINDS.map((kind) =>
      resolveEffectPath(effect({ kind, target: kind === "settings" ? "theme" : "id_1" }), ctx)
    )
    expect(Object.fromEntries(TOOL_EFFECT_KINDS.map((kind, i) => [kind, resolved[i]]))).toEqual({
      settings: "?settings=appearance&setting=theme",
      delegation: "/w/ws_1/delegations/id_1",
      // Routeless until the subagent card ships.
      subagent: null,
      // A memo opens in place, so it has no route at all.
      memo: null,
      follow_up: null,
      brief: null,
      doc: "/w/ws_1/s/id_1",
      other: null,
    })
  })
})

describe("EffectRow", () => {
  function renderRow(e: AgentToolEffect, workspaceId: string | null = "ws_1") {
    return render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <MemoryRouter>
          <EffectRow effect={e} workspaceId={workspaceId} getSettingsUrl={ctx.getSettingsUrl} variant="grid" />
        </MemoryRouter>
      </QueryClientProvider>
    )
  }

  it("opens a memo in place rather than navigating to the explorer", async () => {
    const detail = vi.spyOn(memosModule, "useMemoDetail").mockReturnValue({
      data: undefined,
      isLoading: true,
    } as ReturnType<typeof memosModule.useMemoDetail>)

    renderRow(effect({ kind: "memo", label: "Saved a memo", target: "memo_1" }))

    const trigger = screen.getByRole("button", { name: /Saved a memo/ })
    expect(screen.queryByRole("link", { name: /Saved a memo/ })).not.toBeInTheDocument()
    // Closed: the memo is not fetched until the row is clicked.
    expect(detail).toHaveBeenCalledWith("ws_1", null)

    await userEvent.click(trigger)

    expect(await screen.findByRole("dialog")).toBeInTheDocument()
    expect(detail).toHaveBeenLastCalledWith("ws_1", "memo_1")
    // The row's own label carries the dialog until the memo resolves.
    expect(screen.getByRole("dialog")).toHaveTextContent("Saved a memo")
  })
})
