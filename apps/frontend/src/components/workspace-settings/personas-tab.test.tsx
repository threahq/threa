import { beforeEach, describe, expect, it, vi } from "vitest"
import { screen } from "@testing-library/react"
import type { PersonaListItem } from "@threahq/types"
import * as personasHooks from "@/hooks/use-personas"
import * as personaAvatarModule from "@/components/persona-avatar"
import * as followUpModule from "./follow-up-limit-section"
import * as sandboxModule from "./sandbox-internet-section"
import * as defaultCompanionModule from "./default-companion-section"
import * as subagentModelsModule from "./subagent-models-section"
import * as forkDialogModule from "./persona-fork-dialog"
import { PersonasTab } from "./personas-tab"
import { renderWorkspaceSettings, TEST_WORKSPACE_ID } from "./test-harness"

function persona(overrides: Partial<PersonaListItem> & Pick<PersonaListItem, "id" | "slug" | "name">): PersonaListItem {
  return {
    description: null,
    avatarEmoji: null,
    model: "openrouter:anthropic/claude-haiku-4.5",
    kind: "custom",
    ownerUserId: null,
    avatarUrl: null,
    isCustomized: false,
    status: "archived",
    ...overrides,
  }
}

describe("PersonasTab", () => {
  beforeEach(() => {
    vi.restoreAllMocks()
    vi.spyOn(personasHooks, "usePersonas").mockReturnValue({
      data: [],
      isLoading: false,
      isError: false,
      refetch: vi.fn(),
    } as unknown as ReturnType<typeof personasHooks.usePersonas>)
    vi.spyOn(personasHooks, "useUnarchivePersona").mockReturnValue({
      isPending: false,
      mutate: vi.fn(),
    } as unknown as ReturnType<typeof personasHooks.useUnarchivePersona>)
    vi.spyOn(personaAvatarModule, "PersonaListAvatar").mockImplementation((() => null) as never)
    vi.spyOn(forkDialogModule, "PersonaForkDialog").mockImplementation((() => null) as never)
    vi.spyOn(defaultCompanionModule, "DefaultCompanionSection").mockImplementation((() => null) as never)
    vi.spyOn(followUpModule, "FollowUpLimitSection").mockImplementation((() => null) as never)
    vi.spyOn(subagentModelsModule, "SubagentModelsSection").mockImplementation((() => null) as never)
    vi.spyOn(sandboxModule, "SandboxInternetSection").mockImplementation((() => null) as never)
  })

  it("should leave the admin's personal archived personas out of the workspace roster when the archived endpoint returns them", () => {
    vi.spyOn(personasHooks, "useArchivedPersonas").mockReturnValue({
      data: [
        persona({ id: "persona_old_coach", slug: "old-coach", name: "Old Coach" }),
        persona({ id: "persona_mine", slug: "mine", name: "My Helper", kind: "personal", ownerUserId: "usr_admin" }),
      ],
    } as unknown as ReturnType<typeof personasHooks.useArchivedPersonas>)

    renderWorkspaceSettings(<PersonasTab workspaceId={TEST_WORKSPACE_ID} />, { permissions: null })

    expect({
      summary: screen.queryByText(/\d+ archived/)?.textContent,
      personalUnarchive: screen.queryByRole("button", { name: "Unarchive My Helper", hidden: true }),
    }).toEqual({ summary: "1 archived", personalUnarchive: null })
  })
})
