import { describe, it, expect, beforeEach, vi } from "vitest"
import { render, screen, userEvent, spyOnExport } from "@/test"
import { SMART_SIDEBAR_CONFIG, type SidebarConfig } from "@threahq/types"
import * as sidebarConfigHook from "@/hooks/use-sidebar-config"
import * as workspaceStore from "@/stores/workspace-store"
import * as contexts from "@/contexts"
import * as dialogModule from "@/components/ui/responsive-dialog"
import { SidebarEditorDialog } from "./sidebar-editor"
import { createCustomSection, moveSection, removeSection, renameCustomSection } from "./sidebar-config"

const WORKSPACE_ID = "ws_1"

const setConfig = vi.fn()
const setBasePreset = vi.fn()

/** Drive `useSidebarConfig` to return the given config + capture writes. */
function useConfig(config: SidebarConfig) {
  vi.spyOn(sidebarConfigHook, "useSidebarConfig").mockReturnValue({
    config,
    setConfig,
    setBasePreset,
    isSaving: false,
  })
}

/** Render dialog content inline so the radix portal/open-state doesn't gate assertions. */
function Passthrough({ children }: { children?: React.ReactNode }) {
  return <div>{children}</div>
}

function mount() {
  return render(<SidebarEditorDialog workspaceId={WORKSPACE_ID} open onOpenChange={vi.fn()} />)
}

describe("SidebarEditorDialog", () => {
  beforeEach(() => {
    vi.restoreAllMocks()
    setConfig.mockClear()
    setBasePreset.mockClear()
    vi.spyOn(workspaceStore, "useWorkspaceLabels").mockReturnValue([])
    vi.spyOn(contexts, "usePreferences").mockReturnValue({
      preferences: null,
    } as unknown as ReturnType<typeof contexts.usePreferences>)

    for (const key of [
      "ResponsiveDialog",
      "ResponsiveDialogContent",
      "ResponsiveDialogHeader",
      "ResponsiveDialogBody",
      "ResponsiveDialogFooter",
      "ResponsiveDialogTitle",
      "ResponsiveDialogDescription",
    ] as const) {
      spyOnExport(dialogModule, key).mockReturnValue(Passthrough as never)
    }
  })

  it("hides a quick link via its visibility control", async () => {
    useConfig(SMART_SIDEBAR_CONFIG)
    mount()

    await userEvent.click(screen.getByRole("radio", { name: "Hide Drafts" }))

    expect(setConfig).toHaveBeenCalledWith({
      ...SMART_SIDEBAR_CONFIG,
      quickLinks: SMART_SIDEBAR_CONFIG.quickLinks.map((l) => (l.key === "drafts" ? { ...l, visibility: "hidden" } : l)),
    })
  })

  it("removes a section, persisting the config without it", async () => {
    useConfig(SMART_SIDEBAR_CONFIG)
    mount()

    await userEvent.click(screen.getByRole("button", { name: "Remove Recent" }))

    expect(setConfig).toHaveBeenCalledWith(removeSection(SMART_SIDEBAR_CONFIG, "recent"))
  })

  it("resets a customized layout back to its base preset", async () => {
    // A reordered Smart layout — diverged from the preset, so Reset is enabled.
    useConfig(moveSection(SMART_SIDEBAR_CONFIG, "other", "important"))
    mount()

    await userEvent.click(screen.getByRole("button", { name: "Reset preset" }))

    expect(setBasePreset).toHaveBeenCalledWith("smart")
  })

  it("creates a custom section from the inline creator", async () => {
    useConfig(SMART_SIDEBAR_CONFIG)
    mount()

    await userEvent.type(screen.getByRole("textbox", { name: "New custom section name" }), "Work")
    await userEvent.click(screen.getByRole("button", { name: "Add section" }))

    expect(setConfig).toHaveBeenCalledTimes(1)
    const next = setConfig.mock.calls[0][0] as SidebarConfig
    // Appended as an empty custom section (the id is minted at create time).
    expect(next.sections.at(-1)?.spec).toMatchObject({ kind: "custom", name: "Work", streamIds: [] })
    expect(next.sections.slice(0, -1)).toEqual(SMART_SIDEBAR_CONFIG.sections)
  })

  it("renames a custom section on blur", async () => {
    const config = createCustomSection(SMART_SIDEBAR_CONFIG, "sec_1", "Work")
    useConfig(config)
    mount()

    const input = screen.getByRole("textbox", { name: "Section name" })
    await userEvent.clear(input)
    await userEvent.type(input, "Personal")
    await userEvent.tab()

    expect(setConfig).toHaveBeenCalledWith(renameCustomSection(config, "sec_1", "Personal"))
  })
})
