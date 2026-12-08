import { useEffect, useState } from "react"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { Link, MemoryRouter, Route, Routes, useLocation, useNavigate } from "react-router-dom"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { WORKSPACE_PERMISSION_SCOPES, type SettingsTab } from "@threahq/types"
import { SettingsProvider } from "@/contexts"
import * as contextsModule from "@/contexts"
import * as useMobileModule from "@/hooks/use-mobile"
import * as useWorkspacesModule from "@/hooks/use-workspaces"
import { DEFAULT_USER_PREFERENCES } from "@threahq/types"
import { clearStreamMemberships, clearStreams, seedStream, seedStreamMembership } from "@/test/workspace-rows"
import { SettingsDialog } from "./settings-dialog"
import * as settingsPagesModule from "./settings-pages"
import * as streamSettingsPageModule from "@/components/stream-settings/stream-settings-dialog"
import { SETTINGS_PAGE_CONFIG } from "./settings-registry"
import { SettingsLink } from "@/components/workspace-settings/settings-link"

/** Stands in for the browser's Back button, which MemoryRouter has none of. */
let goBack: () => void = () => {}

function LocationProbe() {
  const location = useLocation()
  const navigate = useNavigate()
  useEffect(() => {
    goBack = () => navigate(-1)
  }, [navigate])
  return <output data-testid="location">{location.search}</output>
}

async function seedChannel() {
  await seedStream("ws_1", "stream_1", { slug: "design", displayName: null })
}

let captureOnKeyboardPage = false
let linkPreviewSection = false
let linkPreviewsFirst = false
let draftOnPage = false
let settingLinkOnPage = false

function DraftField() {
  const [draft, setDraft] = useState("")
  return <input aria-label="Draft" value={draft} onChange={(event) => setDraft(event.target.value)} />
}

function SettingsOpener() {
  return <Link to="?settings=">Open settings</Link>
}

function renderWindow(search: string, path = "/w/ws_1/s/stream_1") {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={[`${path}${search}`]}>
        <Routes>
          <Route
            path="/w/:workspaceId/*"
            element={
              <SettingsProvider>
                <SettingsOpener />
                <SettingsDialog />
                <LocationProbe />
              </SettingsProvider>
            }
          />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>
  )
}

function LinkPreviewsSection() {
  return (
    <section aria-labelledby="settings-section-link-previews" data-below-the-top="">
      <h3 id="settings-section-link-previews" tabIndex={-1}>
        Link previews
      </h3>
      <div id="setting-link-preview-count" data-setting="link-preview-count" tabIndex={-1}>
        Preview count row
      </div>
    </section>
  )
}

function StubPage({
  tab,
  onShortcutCaptureChange,
}: {
  tab: SettingsTab
  onShortcutCaptureChange: (capturing: boolean) => void
}) {
  useEffect(() => {
    if (tab !== "keyboard" || !captureOnKeyboardPage) return
    onShortcutCaptureChange(true)
    return () => onShortcutCaptureChange(false)
  }, [tab, onShortcutCaptureChange])
  return (
    <div>
      <p>{SETTINGS_PAGE_CONFIG[tab].label} page</p>
      <div id="setting-theme" tabIndex={-1}>
        Theme row
      </div>
      {tab === "messages" && linkPreviewSection && linkPreviewsFirst && <LinkPreviewsSection />}
      {tab === "messages" && linkPreviewSection && (
        <section aria-labelledby="settings-section-opening">
          <h3 id="settings-section-opening" tabIndex={-1}>
            Opening streams
          </h3>
        </section>
      )}
      {tab === "messages" && linkPreviewSection && !linkPreviewsFirst && <LinkPreviewsSection />}
      {draftOnPage && <DraftField />}
      {settingLinkOnPage && <SettingsLink setting="pronouns">Pronouns</SettingsLink>}
    </div>
  )
}

describe("SettingsDialog", () => {
  afterEach(async () => {
    await clearStreams()
    await clearStreamMemberships()
  })

  beforeEach(() => {
    vi.restoreAllMocks()
    captureOnKeyboardPage = false
    linkPreviewSection = false
    linkPreviewsFirst = false
    draftOnPage = false
    settingLinkOnPage = false
    vi.spyOn(settingsPagesModule, "SettingsPage").mockImplementation((props) => <StubPage {...props} />)
    vi.spyOn(useWorkspacesModule, "useViewerPermissions").mockReturnValue([])
    vi.spyOn(useWorkspacesModule, "useCurrentWorkspaceUser").mockReturnValue(null)
    vi.spyOn(streamSettingsPageModule, "StreamSettingsPage").mockImplementation(({ tab }) => <p>Stream {tab} page</p>)
  })

  it("opens on an overview of both groups with search focused", async () => {
    renderWindow("?settings=")

    const overview = await screen.findByRole("region", { name: "You" })
    expect(within(overview).getByRole("link", { name: /^Appearance/ })).toHaveTextContent(
      SETTINGS_PAGE_CONFIG.appearance.covers
    )
    expect(screen.getByRole("region", { name: "Workspace" })).toBeInTheDocument()
    expect(screen.getByRole("heading", { level: 2, name: "Overview" })).toBeInTheDocument()
    expect(screen.getByRole("combobox", { name: "Search settings" })).toHaveFocus()
    expect(screen.getByRole("link", { name: "Overview" })).toHaveAttribute("aria-current", "page")
  })

  it("marks admin-only pages for admins, in the nav and on the overview", async () => {
    vi.spyOn(useWorkspacesModule, "useViewerPermissions").mockReturnValue(Object.values(WORKSPACE_PERMISSION_SCOPES))
    renderWindow("?settings=")

    const nav = await screen.findByRole("navigation", { name: "Settings pages" })
    expect(nav).not.toHaveAttribute("aria-busy")
    const adminPage = within(nav).getByRole("link", { name: "Workspace AI" })
    expect(adminPage).toHaveTextContent("Admins")
    // jsdom's accname skips aria-hidden nodes a description references; browsers read them.
    expect(document.getElementById(adminPage.getAttribute("aria-describedby") ?? "")).toHaveTextContent("Admins only")
    const workspace = screen.getByRole("region", { name: "Workspace" })
    expect(within(workspace).getByRole("link", { name: /Workspace AI/ })).toHaveTextContent("Admins")
    expect(within(workspace).getByRole("link", { name: /Members/ })).not.toHaveTextContent("Admins")
    expect(screen.queryAllByText("View only")).toEqual([])
  })

  it("returns focus to what opened it when it closes", async () => {
    const user = userEvent.setup()
    renderWindow("", "/w/ws_1")

    await user.click(screen.getByRole("link", { name: "Open settings" }))
    await screen.findByRole("dialog")
    await user.keyboard("{Escape}")

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())
    expect(screen.getByRole("link", { name: "Open settings" })).toHaveFocus()
  })

  it("offers stream pages with no stream in view, each asking which stream", async () => {
    renderWindow("?settings=", "/w/ws_1")

    const streams = await screen.findByRole("region", { name: "Stream settings" })
    expect(within(streams).getByRole("link", { name: /^General/ })).toHaveAttribute(
      "href",
      "/w/ws_1?stream-settings=general"
    )
  })

  it("lists a public channel the viewer hasn't joined and its threads, but not a private one", async () => {
    await seedChannel()
    await seedStream("ws_1", "stream_2", {
      type: "thread",
      parentStreamId: "stream_1",
      rootStreamId: "stream_1",
      displayName: "Launch plan",
    })
    await seedStream("ws_1", "stream_3", { slug: "secret", visibility: "private" })
    await seedStream("ws_1", "stream_4", {
      type: "thread",
      parentStreamId: "stream_3",
      rootStreamId: "stream_3",
      displayName: "Hidden plan",
    })
    await seedStreamMembership("ws_1", "stream_4")
    renderWindow("?stream-settings=general", "/w/ws_1")

    expect(await screen.findByRole("link", { name: /#design › Launch plan/ })).toHaveAttribute(
      "href",
      "/w/ws_1?stream-settings=general&sid=stream_2"
    )
    expect(screen.getByRole("link", { name: /^#design$/ })).toHaveAttribute(
      "href",
      "/w/ws_1?stream-settings=general&sid=stream_1"
    )
    expect(screen.queryByRole("link", { name: /secret|Hidden plan/ })).toBeNull()
  })

  it("reads a thread left on its default as the level it inherits from its stream", async () => {
    await seedChannel()
    await seedStreamMembership("ws_1", "stream_1", { notificationLevel: "muted" })
    await seedStream("ws_1", "stream_2", {
      type: "thread",
      parentStreamId: "stream_1",
      rootStreamId: "stream_1",
      displayName: "Launch plan",
    })
    await seedStreamMembership("ws_1", "stream_2")
    renderWindow("?settings=", "/w/ws_1/s/stream_2")

    const thread = await screen.findByRole("region", { name: /^This stream/ })
    await waitFor(() =>
      expect(within(thread).getByRole("link", { name: /^General/ })).toHaveTextContent("Notify: thread default · muted")
    )
  })

  it("asks which stream a stream setting found with no stream in view opens on", async () => {
    await seedChannel()
    await seedStreamMembership("ws_1", "stream_1")
    const user = userEvent.setup()
    renderWindow("?settings=", "/w/ws_1")

    await user.type(await screen.findByRole("combobox", { name: "Search settings" }), "mute channel")
    expect(await screen.findByRole("option", { name: /Notify me about/ })).toHaveTextContent(
      "Any stream › General › Your notifications"
    )
    await user.keyboard("{Enter}")
    expect(screen.getByTestId("location").textContent).toBe("?stream-settings=general&setting=stream-notifications")
    expect(await screen.findByRole("heading", { level: 2, name: "Choose a stream" })).toBeInTheDocument()

    await user.click(await screen.findByRole("link", { name: /#design/ }))
    expect(screen.getByTestId("location").textContent).toBe(
      "?stream-settings=general&setting=stream-notifications&sid=stream_1"
    )
    expect(await screen.findByText("Stream general page")).toBeVisible()
  })

  it("lists settings changed from their default, with a reset that writes the default back", async () => {
    const updatePreferences = vi.fn().mockResolvedValue(undefined)
    vi.spyOn(contextsModule, "usePreferencesOptional").mockReturnValue({
      preferences: { ...DEFAULT_USER_PREFERENCES, theme: "dark" },
      updatePreferences,
    } as unknown as ReturnType<typeof contextsModule.usePreferencesOptional>)
    const user = userEvent.setup()
    renderWindow("?settings=")

    await user.click(await screen.findByRole("button", { name: /Changed from default/ }))
    const changed = screen.getByRole("list", { name: "Changed from default" })
    expect(within(changed).getByRole("link", { name: /Theme/ })).toHaveAttribute(
      "href",
      "/w/ws_1/s/stream_1?settings=appearance&setting=theme"
    )
    await user.click(within(changed).getByRole("button", { name: "Reset Theme" }))

    expect(updatePreferences).toHaveBeenCalledWith({ theme: DEFAULT_USER_PREFERENCES.theme })
  })

  it("finds a setting by the symptom a user describes and lands on its row", async () => {
    const user = userEvent.setup()
    renderWindow("?settings=")

    await user.type(await screen.findByRole("combobox", { name: "Search settings" }), "dark mode")
    expect(await screen.findByRole("option", { name: /Theme/ })).toBeInTheDocument()

    await user.keyboard("{Enter}")

    expect(screen.getByTestId("location")).toHaveTextContent("?settings=appearance&setting=theme")
    expect(await screen.findByText("Appearance page")).toBeVisible()
  })

  it("focuses and highlights the setting a link names", async () => {
    renderWindow("?settings=appearance&setting=theme")

    const row = await screen.findByText("Theme row")
    await waitFor(() => expect(row).toHaveFocus())
    expect(row).toHaveAttribute("data-highlighted", "true")
  })

  it("clears a search on Escape before closing the window", async () => {
    const user = userEvent.setup()
    renderWindow("?settings=")

    const search = await screen.findByRole("combobox", { name: "Search settings" })
    await user.type(search, "preview")
    await user.keyboard("{Escape}")

    expect(search).toHaveValue("")
    expect(screen.getByRole("dialog")).toBeInTheDocument()

    await user.keyboard("{Escape}")
    await waitFor(() => expect(screen.getByTestId("location")).not.toHaveTextContent("settings="))
  })

  it("does not close on Escape while a shortcut is being captured", async () => {
    const user = userEvent.setup()
    captureOnKeyboardPage = true
    renderWindow("?settings=keyboard")

    await screen.findByText("Keyboard & composer page")
    await user.keyboard("{Escape}")

    expect(screen.getByRole("dialog")).toBeInTheDocument()
    expect(screen.getByTestId("location")).toHaveTextContent("?settings=keyboard")
  })

  it("moves the active result with the arrow keys and opens it with Enter", async () => {
    const user = userEvent.setup()
    renderWindow("?settings=")

    const search = await screen.findByRole("combobox", { name: "Search settings" })
    await user.type(search, "collapse")
    const options = within(screen.getByRole("listbox", { name: "Settings" })).getAllByRole("option")
    expect(search).toHaveAttribute("aria-activedescendant", options[0].id)
    expect(options[0]).toHaveAttribute("aria-selected", "true")

    await user.keyboard("{ArrowDown}")
    expect(search).toHaveAttribute("aria-activedescendant", options[1].id)
    await user.keyboard("{ArrowUp}{ArrowUp}")
    expect(search).toHaveAttribute("aria-activedescendant", options[options.length - 1].id)

    await user.keyboard("{ArrowDown}{ArrowDown}{Enter}")
    expect(screen.getByTestId("location")).toHaveTextContent(
      new URL(options[1].getAttribute("href")!, "http://x").search
    )
  })

  it("offers the settings of the stream it was opened from, in search and on the overview", async () => {
    await seedChannel()
    const user = userEvent.setup()
    renderWindow("?settings=")

    const streamCard = await screen.findByRole("region", { name: "This stream · #design" })
    expect(
      streamCard.compareDocumentPosition(screen.getByRole("region", { name: "You" })) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy()
    const nav = screen.getByRole("navigation", { name: "Settings pages" })
    expect(
      within(nav)
        .getAllByRole("list")
        .map((list) => document.getElementById(list.getAttribute("aria-labelledby") ?? "")?.textContent)
    ).toEqual(["This stream · #design", "You", "Workspace"])
    expect(within(streamCard).getByRole("link", { name: /^Stream members/ })).toHaveAttribute(
      "href",
      "/w/ws_1/s/stream_1?stream-settings=members&sid=stream_1"
    )

    await user.type(screen.getByRole("combobox", { name: "Search settings" }), "mute channel")
    expect(await screen.findByRole("option", { name: /Notify me about/ })).toHaveTextContent(
      "#design › General › Your notifications"
    )
    await user.keyboard("{Enter}")
    expect(screen.getByTestId("location").textContent).toBe(
      "?stream-settings=general&sid=stream_1&setting=stream-notifications"
    )
    expect(await screen.findByText("Stream general page")).toBeVisible()
    expect(screen.getByRole("heading", { level: 2, name: "General" })).toBeInTheDocument()
  })

  describe("on a phone", () => {
    // jsdom has no Element.scrollTo.
    const scrollTo = vi.fn()

    beforeEach(() => {
      vi.spyOn(useMobileModule, "useIsMobile").mockReturnValue(true)
      scrollTo.mockReset()
      Object.defineProperty(Element.prototype, "scrollTo", { value: scrollTo, configurable: true, writable: true })
    })

    afterEach(() => {
      delete (Element.prototype as Partial<Element>).scrollTo
    })

    it("pushes a page opened from the index, so Back returns to the index", async () => {
      renderWindow("?settings=")

      const index = await screen.findByRole("region", { name: "You" })
      fireEvent.click(within(index).getByRole("link", { name: /^Appearance/ }))
      expect(screen.getByTestId("location")).toHaveTextContent("?settings=appearance")
      expect(await screen.findByText("Appearance page")).toBeInTheDocument()

      act(() => goBack())
      expect(screen.getByTestId("location").textContent).toBe("?settings=")
      expect(await screen.findByRole("region", { name: "You" })).toBeInTheDocument()
    })

    it("closes a drilled page without leaving the index behind", async () => {
      renderWindow("?settings=")

      const index = await screen.findByRole("region", { name: "You" })
      fireEvent.click(within(index).getByRole("link", { name: /^Appearance/ }))
      await screen.findByText("Appearance page")
      fireEvent.click(screen.getByRole("button", { name: "Close settings" }))

      await waitFor(() => expect(screen.getByTestId("location")).not.toHaveTextContent("settings="))
    })
  })
})
