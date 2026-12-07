import { MemoryRouter } from "react-router-dom"
import { beforeEach, describe, expect, it, vi } from "vitest"
import { render, screen, waitFor, within } from "@/test"
import type { AIBudgetResponse } from "@threahq/types"
import * as hooksModule from "@/hooks"
import { resetWorkspaceStoreCache } from "@/stores/workspace-store"
import { resetWorkspaceTableRegistry } from "@/stores/workspace-table-registry"
import { clearWorkspaceMetadata, seedWorkspaceSettings } from "@/test/workspace-rows"
import { SpendLimitsSetting } from "./spend-limits-setting"

function budget(overrides: Partial<AIBudgetResponse["budget"]> = {}): AIBudgetResponse {
  return {
    budget: {
      monthlyBudgetUsd: 50,
      operatorCeilingUsd: 200,
      aiDisabled: false,
      operatorAiDisabled: false,
      ...overrides,
    },
    currentUsage: { totalCostUsd: 12.3 },
  } as AIBudgetResponse
}

function renderRow(data: AIBudgetResponse | undefined) {
  vi.spyOn(hooksModule, "useAIBudget").mockReturnValue({ data } as ReturnType<typeof hooksModule.useAIBudget>)
  return render(
    <MemoryRouter>
      <SpendLimitsSetting workspaceId="ws_1" />
    </MemoryRouter>
  )
}

describe("SpendLimitsSetting", () => {
  beforeEach(async () => {
    vi.restoreAllMocks()
    await clearWorkspaceMetadata()
    resetWorkspaceStoreCache()
    resetWorkspaceTableRegistry()
    await seedWorkspaceSettings("ws_1", { billingTimezone: "Europe/Stockholm" })
  })

  it("shows this month's spend against the limit that applies, linking to where limits are managed", async () => {
    renderRow(budget({ operatorCeilingUsd: 40 }))

    await waitFor(() => expect(hooksModule.useAIBudget).toHaveBeenCalledWith("ws_1", "Europe/Stockholm"))
    const link = screen.getByRole("link", { name: /^Budget and limits/ })
    expect({
      href: link.getAttribute("href"),
      value: within(link).queryByText("$12.30 of $40 this month") !== null,
    }).toEqual({
      href: "/w/ws_1/admin/ai-usage",
      value: true,
    })
  })

  it("says AI is off rather than a spend figure when it is turned off", () => {
    renderRow(budget({ aiDisabled: true }))

    expect(screen.getByText("AI turned off")).toBeInTheDocument()
  })

  it("keeps the link while the budget loads", () => {
    renderRow(undefined)

    expect(screen.queryByText(/this month/)).toBeNull()
    expect(screen.getByRole("link", { name: /^Budget and limits/ })).toBeInTheDocument()
  })
})
