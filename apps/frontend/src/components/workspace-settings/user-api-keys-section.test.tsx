import { beforeEach, describe, expect, it, vi } from "vitest"
import { render, screen, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { API_KEY_ADMIN_SCOPES, API_VERSIONS, CURRENT_API_VERSION, type UserApiKey } from "@threahq/types"
import { workspacesApi } from "@/api/workspaces"
import * as useFormattedDateModule from "@/hooks/use-formatted-date"
import * as useWorkspacesModule from "@/hooks/use-workspaces"
import { TooltipProvider } from "@/components/ui/tooltip"
import { UserApiKeysSection } from "./user-api-keys-section"

const OLDER_API_VERSION = API_VERSIONS[0]

function makeKey(overrides: Partial<UserApiKey> = {}): UserApiKey {
  return {
    id: "uak_1",
    name: "CI pipeline",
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

function levelRadio(area: string, level: "None" | "Read" | "Write") {
  return within(screen.getByRole("radiogroup", { name: area })).getByRole("radio", { name: level }) as HTMLButtonElement
}

function renderSection(queryClient = new QueryClient()) {
  return render(
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        <UserApiKeysSection workspaceId="ws_1" />
      </TooltipProvider>
    </QueryClientProvider>
  )
}

beforeEach(() => {
  vi.restoreAllMocks()
  vi.spyOn(useWorkspacesModule, "useViewerPermissions").mockReturnValue([...API_KEY_ADMIN_SCOPES])
  vi.spyOn(useFormattedDateModule, "useFormattedDate").mockReturnValue({
    formatDate: (date: Date) => date.toISOString().slice(0, 10),
    formatTime: (date: Date) => date.toISOString(),
    formatRelative: (date: Date) => date.toISOString(),
    formatDue: (date: Date) => date.toISOString(),
    formatFull: (date: Date) => date.toISOString(),
  })
})

describe("UserApiKeysSection — API version pin", () => {
  it("shows the tracked-latest state for an unpinned key and pins it to a dated version", async () => {
    vi.spyOn(workspacesApi, "listUserApiKeys").mockResolvedValue([makeKey({ apiVersion: null })])
    const update = vi
      .spyOn(workspacesApi, "updateUserApiKeyVersion")
      .mockResolvedValue(makeKey({ apiVersion: CURRENT_API_VERSION }))
    const user = userEvent.setup()

    renderSection()

    const trigger = await screen.findByRole("button", {
      name: new RegExp(`API version:.*Latest \\(${CURRENT_API_VERSION}\\)`),
    })
    await user.click(trigger)

    await user.click(await screen.findByRole("menuitemradio", { name: CURRENT_API_VERSION }))

    await waitFor(() => expect(update).toHaveBeenCalledWith("ws_1", "uak_1", CURRENT_API_VERSION))
  })
})

const formVersionTrigger = () => screen.getByRole("button", { name: /API version/ }) as HTMLButtonElement

async function duplicate(user: ReturnType<typeof userEvent.setup>, keyName: string) {
  await user.click(await screen.findByRole("button", { name: `Actions for ${keyName}` }))
  await user.click(await screen.findByRole("menuitem", { name: "Duplicate" }))
}

describe("UserApiKeysSection — create and duplicate", () => {
  it("builds a key's permissions from a preset, a group level, and one expanded permission", async () => {
    vi.spyOn(workspacesApi, "listUserApiKeys").mockResolvedValue([])
    const create = vi
      .spyOn(workspacesApi, "createUserApiKey")
      .mockResolvedValue({ key: makeKey({ id: "uak_2", name: "bot" }), value: "threa_uk_new" })
    const user = userEvent.setup()

    renderSection()

    await user.click(await screen.findByRole("button", { name: "New key" }))
    await user.type(screen.getByLabelText("Name"), "bot")
    await user.click(screen.getByRole("radio", { name: "Connected bot" }))
    await user.click(
      within(screen.getByRole("radiogroup", { name: "All Workspace" })).getByRole("radio", { name: "Read" })
    )
    await user.click(screen.getByRole("button", { name: "Streams" }))
    await user.click(screen.getByRole("checkbox", { name: /Write streams/ }))

    expect({
      preset: screen.getByRole("radio", { name: "Connected bot" }).getAttribute("aria-checked"),
      streams: levelRadio("Streams", "Write").getAttribute("aria-checked"),
      labels: levelRadio("Labels", "Read").getAttribute("aria-checked"),
    }).toEqual({ preset: "false", streams: "true", labels: "true" })

    await user.click(screen.getByRole("button", { name: "Create key" }))

    await waitFor(() => expect(create).toHaveBeenCalledTimes(1))
    expect([...create.mock.calls[0][1].scopes].sort()).toEqual(
      [
        "attachments:read",
        "attachments:write",
        "bot-invocations:read",
        "bot-invocations:write",
        "bot-runtime:read",
        "bot-runtime:write",
        "labels:read",
        "memos:read",
        "messages:read",
        "messages:write",
        "streams:read",
        "streams:write",
        "users:read",
      ].sort()
    )
  })

  it("grants managing personal bots from its own write-only row", async () => {
    vi.spyOn(workspacesApi, "listUserApiKeys").mockResolvedValue([])
    const create = vi
      .spyOn(workspacesApi, "createUserApiKey")
      .mockResolvedValue({ key: makeKey({ id: "uak_2", name: "desk" }), value: "threa_uk_new" })
    const user = userEvent.setup()

    renderSection()

    await user.click(await screen.findByRole("button", { name: "New key" }))
    await user.type(screen.getByLabelText("Name"), "desk")
    const options = within(screen.getByRole("radiogroup", { name: "Personal bots" }))
      .getAllByRole("radio")
      .map((radio) => radio.textContent)
    await user.click(levelRadio("Personal bots", "Write"))
    await user.click(screen.getByRole("button", { name: "Create key" }))

    await waitFor(() => expect(create).toHaveBeenCalledTimes(1))
    expect({ options, scopes: create.mock.calls[0][1].scopes }).toEqual({
      options: ["None", "Write"],
      scopes: ["bots:create:personal"],
    })
  })

  it("mints a new key from an existing key's name, scopes, and pin, dropping scopes keys can no longer hold", async () => {
    vi.spyOn(workspacesApi, "listUserApiKeys").mockResolvedValue([
      makeKey({ scopes: ["messages:write", "streams:read", "workspace:owner"], apiVersion: OLDER_API_VERSION }),
    ])
    const create = vi
      .spyOn(workspacesApi, "createUserApiKey")
      .mockResolvedValue({ key: makeKey({ id: "uak_2", name: "CI pipeline (copy)" }), value: "threa_uk_new" })
    const user = userEvent.setup()

    renderSection()

    await duplicate(user, "CI pipeline")

    const nameInput = screen.getByRole("textbox", {
      name: "Name",
      description: "Not copied, no longer available for keys: Manage workspace owners",
    }) as HTMLInputElement
    expect(nameInput.value).toBe("CI pipeline (copy)")

    await user.click(screen.getByRole("button", { name: "Create key" }))

    await waitFor(() =>
      expect(create).toHaveBeenCalledWith("ws_1", {
        name: "CI pipeline (copy)",
        scopes: ["messages:write", "streams:read"],
        apiVersion: OLDER_API_VERSION,
      })
    )
    expect(await screen.findByText("New key: CI pipeline (copy)")).toBeTruthy()
  })

  it("requires an expiry within 90 days once an admin permission is ticked", async () => {
    vi.spyOn(workspacesApi, "listUserApiKeys").mockResolvedValue([])
    const create = vi
      .spyOn(workspacesApi, "createUserApiKey")
      .mockResolvedValue({ key: makeKey({ id: "uak_2", name: "admin agent" }), value: "threa_uk_new" })
    const user = userEvent.setup()

    renderSection()

    await user.click(await screen.findByRole("button", { name: "New key" }))
    await user.type(screen.getByLabelText("Name"), "admin agent")
    await user.click(screen.getByRole("radio", { name: "Read only" }))
    expect(screen.queryByLabelText("Expires")).toBeNull()

    await user.click(screen.getByRole("checkbox", { name: /Administer workspace/ }))
    const createButton = screen.getByRole("button", { name: "Create key" }) as HTMLButtonElement
    const expires = screen.getByLabelText("Expires") as HTMLInputElement
    expect({ required: expires.required, createDisabled: createButton.disabled }).toEqual({
      required: true,
      createDisabled: true,
    })

    const dateOut = (days: number) => {
      const d = new Date(Date.now() + days * 24 * 60 * 60 * 1000)
      return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`
    }
    await user.type(expires, dateOut(120))
    expect(createButton.disabled).toBe(true)

    await user.clear(expires)
    await user.type(expires, dateOut(30))
    await user.click(createButton)

    await waitFor(() => expect(create).toHaveBeenCalledTimes(1))
    const input = create.mock.calls[0][1]
    expect({ admin: input.scopes.includes("workspace:admin"), hasExpiry: typeof input.expiresAt }).toEqual({
      admin: true,
      hasExpiry: "string",
    })
  })

  it("offers only the admin permissions the viewer holds", async () => {
    vi.spyOn(useWorkspacesModule, "useViewerPermissions").mockReturnValue(["messages:read", "members:write"])
    vi.spyOn(workspacesApi, "listUserApiKeys").mockResolvedValue([])
    const user = userEvent.setup()

    renderSection()

    await user.click(await screen.findByRole("button", { name: "New key" }))

    expect({
      members: screen.queryByRole("checkbox", { name: /Manage members/ }) !== null,
      workspaceAdmin: screen.queryByRole("checkbox", { name: /Administer workspace/ }) !== null,
      manageBots: screen.queryByRole("checkbox", { name: /Manage bots/ }) !== null,
    }).toEqual({ members: true, workspaceAdmin: false, manageBots: false })
  })

  it("locks the dialog until an in-flight create settles", async () => {
    vi.spyOn(workspacesApi, "listUserApiKeys").mockResolvedValue([makeKey()])
    let resolveCreate!: (value: { key: UserApiKey; value: string }) => void
    vi.spyOn(workspacesApi, "createUserApiKey").mockReturnValue(
      new Promise((resolve) => {
        resolveCreate = resolve
      })
    )
    const user = userEvent.setup()

    renderSection()

    await duplicate(user, "CI pipeline")
    await user.click(screen.getByRole("button", { name: "Create key" }))

    await waitFor(() =>
      expect({
        name: (screen.getByLabelText("Name") as HTMLInputElement).disabled,
        scope: levelRadio("Messages", "Write").disabled,
        version: formVersionTrigger().disabled,
        cancel: (screen.getByRole("button", { name: "Cancel" }) as HTMLButtonElement).disabled,
      }).toEqual({ name: true, scope: true, version: true, cancel: true })
    )
    await user.keyboard("{Escape}")
    expect(screen.getByRole("dialog")).toBeTruthy()

    resolveCreate({ key: makeKey({ id: "uak_2", name: "CI pipeline (copy)" }), value: "threa_uk_new" })

    expect(await screen.findByText("New key: CI pipeline (copy)")).toBeTruthy()
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())
  })
})
