import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react"
import { MemoryRouter, Route, Routes } from "react-router-dom"
import { StreamTypes } from "@threahq/types"
import { spyOnExport } from "@/test"
import { createMockStream } from "@/test/fixtures"
import * as workspaceStoreModule from "@/stores/workspace-store"
import * as pointerModule from "@/hooks/use-pointer"
import * as mobileModule from "@/hooks/use-mobile"
import * as timelineModule from "@/components/timeline"
import * as boundaryModule from "@/components/stream-error-boundary"
import * as panelHostModule from "@/components/layout/panel-host"
import * as contextsModule from "@/contexts"
import { PanelProvider, usePanel } from "@/contexts"
import { useAgentBlock } from "@/components/timeline/agent-block-context"
import * as draftEditorModule from "./aside-draft-editor"
import { clearCallState } from "@/stores/call-store"
import { __resetCallPrefsForTests } from "@/stores/call-prefs-store"
import {
  ASIDE_DRAFT_DEFAULT_HEIGHT,
  getAsideSheetDetent,
  getAsideState,
  openAside,
  resetAsideStoreCache,
  useAsideForHost,
} from "@/stores/aside-store"
import { AsideMobileSheet, useAsideHost, useAsideIsSheet } from "./index"
import { AsidePanel } from "./aside-panel"

const HOST_PATH = "/w/ws_1/board"
const ASIDE = "stream_aside_1"
const aside = createMockStream({
  id: ASIDE,
  type: StreamTypes.ASIDE,
  displayName: "churn number sanity-check",
  parentStreamId: "stream_host",
  parentAnchorId: "msg_anchor_1",
})

/** The aside the way a page's panes lay it out: a pane beside its stream, or a sheet where there is no room for one. */
function Page() {
  const hostKey = useAsideHost()
  return (
    <PanelProvider>
      <AsideSurface hostKey={hostKey} />
    </PanelProvider>
  )
}

function AsideSurface({ hostKey }: { hostKey: string }) {
  const current = useAsideForHost(hostKey)
  const isSheet = useAsideIsSheet()
  if (!current) return null
  return isSheet ? (
    <AsideMobileSheet
      workspaceId="ws_1"
      asideId={current.asideId}
      hostStreamId={current.hostStreamId}
      originScope={current.originScope}
    />
  ) : (
    <AsidePanel workspaceId="ws_1" hostStreamId={current.hostStreamId} />
  )
}

function routes(path = HOST_PATH) {
  return (
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/w/:workspaceId/s/:streamId" element={<Page />} />
        <Route path="/w/:workspaceId/board" element={<Page />} />
      </Routes>
    </MemoryRouter>
  )
}

function renderPage(path = HOST_PATH) {
  return render(routes(path))
}

function openOnHost() {
  openAside({
    hostKey: HOST_PATH,
    hostStreamId: "stream_host",
    asideId: ASIDE,
    originScope: "stream:stream_host",
  })
}

beforeEach(() => {
  resetAsideStoreCache()
  clearCallState()
  __resetCallPrefsForTests()
  localStorage.clear()
  vi.spyOn(workspaceStoreModule, "useWorkspaceStreams").mockReturnValue([aside] as never)
  vi.spyOn(mobileModule, "useIsSplitCapable").mockReturnValue(true)
  vi.spyOn(contextsModule, "usePreferences").mockReturnValue({
    preferences: null,
  } as unknown as ReturnType<typeof contextsModule.usePreferences>)
  vi.spyOn(contextsModule, "useSidebar").mockReturnValue({ isMobile: false } as ReturnType<
    typeof contextsModule.useSidebar
  >)
  // The chat pane is the real companion timeline; its data plumbing is out of
  // scope here, so the barrel export renders a marker carrying the stream it
  // was mounted against.
  spyOnExport(timelineModule, "StreamContent").mockReturnValue(((props: { streamId: string; autoFocus?: boolean }) => (
    <div
      data-testid="stream-content"
      data-stream-id={props.streamId}
      data-auto-focus={props.autoFocus ? "true" : undefined}
    />
  )) as never)
  spyOnExport(boundaryModule, "StreamErrorBoundary").mockReturnValue(((props: { children: React.ReactNode }) => (
    <>{props.children}</>
  )) as never)
  // The thread panel is the page's own, mounted wholesale; here it is a marker
  // that can be closed.
  spyOnExport(panelHostModule, "PanelHost").mockReturnValue((() => (
    <button data-testid="panel-host" onClick={usePanel().closePanel}>
      Close thread
    </button>
  )) as never)
})

afterEach(() => vi.restoreAllMocks())

describe("aside surfaces", () => {
  it("should carry an agent reply into an aside draft, never the chat composer", async () => {
    // The companion timeline's "Insert into draft" action, reduced to the one
    // call it makes on the provider the pane mounts around it.
    spyOnExport(timelineModule, "StreamContent").mockReturnValue(((props: { streamId: string }) => {
      const agentBlock = useAgentBlock()
      // The host pane mounts one of these too; only the aside's sits inside the
      // provider, and only it offers the action.
      if (props.streamId !== ASIDE) return <div data-testid="stream-content" />
      return (
        <button
          type="button"
          onClick={() =>
            agentBlock?.insertAgentBlock({
              authorId: "persona_01ARIADNE",
              authorName: "Ariadne",
              content: [{ type: "paragraph", content: [{ type: "text", text: "Two options." }] }],
            })
          }
        >
          insert into draft
        </button>
      )
    }) as never)
    // The editor's own append is covered in aside-draft-editor.test.tsx; here
    // it reports what the pane handed it.
    spyOnExport(draftEditorModule, "AsideDraftEditor").mockReturnValue(((props: {
      scope: string
      pendingAgentBlocks?: { authorId: string }[]
    }) => (
      <div
        data-testid="aside-draft-editor"
        data-draft-scope={props.scope}
        data-pending={props.pendingAgentBlocks?.map((block) => block.authorId).join(",")}
      />
    )) as never)
    renderPage()
    openOnHost()

    fireEvent.click(await screen.findByRole("button", { name: "insert into draft" }))

    const editor = await screen.findByTestId("aside-draft-editor")
    expect(editor.getAttribute("data-draft-scope")).toMatch(/^aside:stream_aside_1:draft_/)
    expect(editor).toHaveAttribute("data-pending", "persona_01ARIADNE")
    // The conversation stays on screen beside the draft — a draft is written
    // FROM what was just said — and the block went nowhere but the draft.
    expect(screen.getByRole("button", { name: "insert into draft" })).toBeInTheDocument()
    expect(screen.getByTestId("aside-drafts")).toHaveAttribute("data-open", "true")
  })

  it("divides the aside between the draft and the conversation on a drag, keyboard included", async () => {
    spyOnExport(draftEditorModule, "AsideDraftEditor").mockReturnValue((() => <div />) as never)
    renderPage()
    openOnHost()

    fireEvent.click(await screen.findByRole("button", { name: /drafts?$/i }))
    fireEvent.click(screen.getByRole("button", { name: "Start a draft" }))

    const drafts = await screen.findByTestId("aside-drafts")
    expect(drafts).toHaveStyle({ height: `${ASIDE_DRAFT_DEFAULT_HEIGHT}px` })

    const divider = screen.getByRole("separator", { name: "Resize draft" })
    divider.setPointerCapture = vi.fn()
    divider.releasePointerCapture = vi.fn()
    fireEvent.pointerDown(divider, { pointerId: 1, clientY: 400, isPrimary: true, button: 0 })
    fireEvent.pointerMove(divider, { pointerId: 1, clientY: 460 })
    fireEvent.pointerUp(divider, { pointerId: 1, clientY: 460 })
    await waitFor(() =>
      expect(screen.getByTestId("aside-drafts")).toHaveStyle({ height: `${ASIDE_DRAFT_DEFAULT_HEIGHT + 60}px` })
    )

    fireEvent.keyDown(divider, { key: "ArrowUp", shiftKey: true })
    await waitFor(() => expect(screen.getByTestId("aside-drafts")).toHaveStyle({ height: "316px" }))
  })

  it("should drop the aside when its host page goes away", async () => {
    const view = renderPage()
    openOnHost()
    await screen.findByTestId("aside-panel")

    view.unmount()
    expect(getAsideState()).toBeNull()
  })

  describe("on a phone", () => {
    beforeEach(() => {
      vi.spyOn(pointerModule, "useIsMobileOrCoarse").mockReturnValue(true)
    })

    it("opens as a sheet over the host, with the strip as its handle, and no column", () => {
      openOnHost()
      renderPage()

      const sheet = screen.getByTestId("aside-sheet")
      expect(sheet).toHaveAttribute("data-detent", "peek")
      expect(sheet).toHaveAttribute("data-suppress-pull-refresh", "true")
      expect(screen.getByTestId("aside-sheet-handle")).toBeInTheDocument()
      expect(screen.queryByTestId("aside-panel")).toBeNull()
      expect(screen.getByTestId("stream-content")).toHaveAttribute("data-stream-id", ASIDE)
    })

    it("takes the typing with it when opened from a composer, and rests at the peek otherwise", () => {
      // Opened from a row or the palette: nothing held focus, the host stays
      // readable above the peek, and no keyboard rises on its own.
      openOnHost()
      const { unmount } = renderPage()
      expect(screen.getByTestId("stream-content")).not.toHaveAttribute("data-auto-focus")
      unmount()
      resetAsideStoreCache()

      // Opened from the host composer (`/aside`): that composer is now under
      // the sheet, so its focus — and the keyboard — move to the aside's own.
      const hostEditor = document.createElement("div")
      hostEditor.setAttribute("contenteditable", "true")
      hostEditor.tabIndex = 0
      Object.defineProperty(hostEditor, "isContentEditable", { value: true })
      document.body.appendChild(hostEditor)
      act(() => hostEditor.focus())
      try {
        openOnHost()
        renderPage()
        expect(screen.getByTestId("stream-content")).toHaveAttribute("data-auto-focus", "true")
      } finally {
        hostEditor.remove()
      }
    })

    it("closes when the sheet is dragged to the floor, and nothing is left behind", () => {
      openOnHost()
      renderPage()

      const handle = screen.getByTestId("aside-sheet-handle")
      const sheet = screen.getByTestId("aside-sheet")
      // jsdom has no layout: the sheet reports its resting peek height.
      sheet.getBoundingClientRect = () => ({
        height: 360,
        top: 0,
        bottom: 0,
        left: 0,
        right: 0,
        width: 0,
        x: 0,
        y: 0,
        toJSON: () => ({}),
      })
      handle.setPointerCapture = vi.fn()

      fireEvent.pointerDown(handle, { pointerId: 1, clientY: 100 })
      fireEvent.pointerMove(handle, { pointerId: 1, clientY: 500 })
      fireEvent.pointerUp(handle, { pointerId: 1, clientY: 500 })

      // Dragged to the floor: the aside is left, not parked. The anchor row in
      // the host timeline is the way back in.
      expect(getAsideState()).toBeNull()
      expect(screen.queryByTestId("aside-sheet")).toBeNull()
    })

    it("resizes while the composer keeps focus — a drag never closes the keyboard", () => {
      openOnHost()
      renderPage()

      const handle = screen.getByTestId("aside-sheet-handle")
      const sheet = screen.getByTestId("aside-sheet")
      const editor = document.createElement("div")
      editor.setAttribute("contenteditable", "true")
      editor.tabIndex = 0
      sheet.appendChild(editor)
      Object.defineProperty(editor, "isContentEditable", { value: true })
      act(() => editor.focus())
      expect(sheet).toHaveStyle({ height: "100%" })
      sheet.getBoundingClientRect = () => ({
        height: 360,
        top: 0,
        bottom: 0,
        left: 0,
        right: 0,
        width: 0,
        x: 0,
        y: 0,
        toJSON: () => ({}),
      })
      handle.setPointerCapture = vi.fn()

      // Pull up to full, like the composer's own resize handle: preventDefault
      // on pointerdown keeps focus — and the keyboard — where it is.
      const down = fireEvent.pointerDown(handle, { pointerId: 1, clientY: 500 })
      expect(down).toBe(false)
      fireEvent.pointerMove(handle, { pointerId: 1, clientY: 100 })
      fireEvent.pointerUp(handle, { pointerId: 1, clientY: 100 })

      expect(document.activeElement).toBe(editor)
      expect(getAsideSheetDetent()).toBe("full")
      expect(handle.setPointerCapture).toHaveBeenCalled()
    })
  })
})
