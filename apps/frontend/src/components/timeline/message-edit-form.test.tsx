import type { ComponentType, PropsWithChildren } from "react"
import { describe, it, expect, vi, beforeEach } from "vitest"
import { spyOnExport } from "@/test/spy"
import { render, screen, fireEvent, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { TooltipProvider } from "@/components/ui/tooltip"
import * as inputModeModule from "@/hooks/use-input-mode"
import * as drawerModule from "@/components/ui/drawer"
import * as editorModule from "@/components/editor"
import * as prosemirrorModule from "@threahq/prosemirror"
import * as contextsModule from "@/contexts"
import * as authModule from "@/auth"
import * as referenceAudienceModule from "@/hooks/use-reference-audience"
import type { ComposerSendWarning } from "@/lib/reference-audience"
import { toast } from "sonner"
import { ApiError } from "@/api"
// eslint-disable-next-line no-restricted-imports -- test reads the real outbox the form writes to
import { db } from "@/db"
import type { MentionStreamContext } from "@/hooks/use-mentionables"
import { FeedRowHoldContext, FeedRowKeyContext } from "@/components/board/feed-row-hold"
import { MessageEditForm } from "./message-edit-form"
import * as streamStoreModule from "@/stores/stream-store"
import { setStorageAccount } from "@/lib/account-storage"
import { ShareErrorCodes, StreamConnectionErrorCodes, type JSONContent } from "@threahq/types"
import { SHARE_PRIVACY_WARNING_MESSAGE } from "@/lib/share-privacy-toast"

type ToastOptions = {
  action?: { label: string; onClick?: (event: never) => void }
  cancel?: { label: string; onClick?: (event: never) => void }
}

let inputModeMockValue: inputModeModule.InputMode = "mouse"
let drawerPointerDownOutside: ((event: { target: EventTarget; preventDefault: () => void }) => void) | undefined

beforeEach(() => {
  vi.restoreAllMocks()
  inputModeMockValue = "mouse"

  vi.spyOn(inputModeModule, "useInputMode").mockImplementation(() => inputModeMockValue)
  vi.spyOn(authModule, "useUser").mockReturnValue({ id: "workos_usr_1" } as ReturnType<typeof authModule.useUser>)

  spyOnExport(drawerModule, "Drawer").mockReturnValue((({ children }: { children: React.ReactNode }) => (
    <div data-testid="drawer-root">{children}</div>
  )) as unknown as typeof drawerModule.Drawer)
  spyOnExport(drawerModule, "DrawerContent").mockReturnValue((({
    children,
    className,
    onPointerDownOutside,
  }: {
    children: React.ReactNode
    className?: string
    onPointerDownOutside?: typeof drawerPointerDownOutside
  }) => {
    drawerPointerDownOutside = onPointerDownOutside
    return (
      <div data-testid="drawer-content" className={className}>
        {children}
      </div>
    )
  }) as unknown as typeof drawerModule.DrawerContent)
  spyOnExport(drawerModule, "DrawerTitle").mockReturnValue((({
    children,
    className,
  }: {
    children: React.ReactNode
    className?: string
  }) => <h2 className={className}>{children}</h2>) as unknown as typeof drawerModule.DrawerTitle)

  spyOnExport(editorModule, "RichEditor").mockReturnValue((({
    value,
    onChange,
    onSubmit,
    placeholder,
    ariaLabel,
    ariaDescribedBy,
  }: {
    value: JSONContent
    onChange: (v: JSONContent) => void
    onSubmit: () => void
    placeholder?: string
    ariaLabel: string
    ariaDescribedBy?: string
    streamContext?: MentionStreamContext
  }) => {
    return (
      <textarea
        data-testid="rich-editor"
        value={JSON.stringify(value)}
        placeholder={placeholder}
        aria-label={ariaLabel}
        aria-describedby={ariaDescribedBy}
        onChange={(e) => {
          try {
            onChange(JSON.parse(e.target.value))
          } catch {}
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter" && !e.shiftKey) {
            e.preventDefault()
            onSubmit()
          }
        }}
      />
    )
  }) as unknown as typeof editorModule.RichEditor)
  vi.spyOn(editorModule, "EditorToolbar").mockImplementation(
    (() => null) as unknown as typeof editorModule.EditorToolbar
  )
  vi.spyOn(editorModule, "EditorActionBar").mockImplementation((({
    trailingContent,
  }: {
    trailingContent: React.ReactNode
  }) => <div>{trailingContent}</div>) as unknown as typeof editorModule.EditorActionBar)
  vi.spyOn(editorModule, "DocumentEditorModal").mockImplementation(
    (() => null) as unknown as typeof editorModule.DocumentEditorModal
  )

  vi.spyOn(prosemirrorModule, "serializeToMarkdown").mockImplementation((json: JSONContent) => {
    const text = json.content?.[0]?.content?.[0]?.text
    return text ?? ""
  })
  vi.spyOn(prosemirrorModule, "parseMarkdown").mockImplementation(
    (md: string) =>
      ({
        type: "doc",
        content: [{ type: "paragraph", content: [{ type: "text", text: md }] }],
      }) as ReturnType<typeof prosemirrorModule.parseMarkdown>
  )

  vi.spyOn(contextsModule, "useMessageService").mockReturnValue({
    update: vi.fn().mockResolvedValue({}),
  } as unknown as ReturnType<typeof contextsModule.useMessageService>)
})

const initialContentJson: JSONContent = {
  type: "doc",
  content: [{ type: "paragraph", content: [{ type: "text", text: "Hello world" }] }],
}

function renderForm(
  props: Partial<React.ComponentProps<typeof MessageEditForm>> = {},
  wrapper?: ComponentType<PropsWithChildren>
) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={queryClient}>
      <contextsModule.ServicesProvider services={{ streams: {} as contextsModule.StreamService }}>
        <TooltipProvider>
          <MessageEditForm
            messageId="msg_1"
            workspaceId="ws_1"
            streamId="stream_1"
            initialContentJson={initialContentJson}
            onSave={vi.fn()}
            onCancel={vi.fn()}
            {...props}
          />
        </TooltipProvider>
      </contextsModule.ServicesProvider>
    </QueryClientProvider>,
    { wrapper }
  )
}

describe("MessageEditForm", () => {
  it("should hold its feed card for as long as the edit is open", () => {
    const release = vi.fn()
    const hold = vi.fn(() => release)
    const { unmount } = renderForm({}, ({ children }) => (
      <FeedRowHoldContext.Provider value={hold}>
        <FeedRowKeyContext.Provider value="conv_1">{children}</FeedRowKeyContext.Provider>
      </FeedRowHoldContext.Provider>
    ))

    expect(hold).toHaveBeenCalledWith("conv_1")
    expect(release).not.toHaveBeenCalled()
    unmount()
    expect(release).toHaveBeenCalledOnce()
  })

  it("should call onCancel when Escape is pressed", () => {
    const onCancel = vi.fn()

    renderForm({ onCancel })

    fireEvent.keyDown(document, { key: "Escape" })

    expect(onCancel).toHaveBeenCalledOnce()
  })

  it("should call onCancel without saving when content is unchanged", async () => {
    const user = userEvent.setup()
    const onCancel = vi.fn()
    const onSave = vi.fn()

    renderForm({ onCancel, onSave })

    await user.click(screen.getByRole("button", { name: "Save" }))

    expect(onCancel).toHaveBeenCalledOnce()
    expect(onSave).not.toHaveBeenCalled()
  })

  it("should call onDelete when submitting with empty content", async () => {
    const user = userEvent.setup()
    const onDelete = vi.fn()
    const onSave = vi.fn()

    const emptyContent: JSONContent = { type: "doc", content: [{ type: "paragraph" }] }
    renderForm({ onDelete, onSave, initialContentJson: emptyContent })

    await user.click(screen.getByRole("button", { name: "Save" }))

    expect(onDelete).toHaveBeenCalledOnce()
    expect(onSave).not.toHaveBeenCalled()
  })
})

describe("MessageEditForm saving", () => {
  const editedContent: JSONContent = {
    type: "doc",
    content: [{ type: "paragraph", content: [{ type: "text", text: "Edited" }] }],
  }

  async function submitEdit(onSave: () => void) {
    const user = userEvent.setup()
    renderForm({ onSave })
    fireEvent.change(screen.getByRole("textbox", { name: "Edit message" }), {
      target: { value: JSON.stringify(editedContent) },
    })
    await user.click(screen.getByRole("button", { name: "Save" }))
  }

  beforeEach(async () => {
    await db.pendingOperations.clear()
  })

  it("should toast an error and neither save nor queue the edit when the server refuses it permanently", async () => {
    const errorToast = vi.spyOn(toast, "error").mockReturnValue("e1")
    const infoToast = vi.spyOn(toast, "info").mockReturnValue("i1")
    vi.spyOn(contextsModule, "useMessageService").mockReturnValue({
      update: vi.fn().mockRejectedValue(new ApiError(403, StreamConnectionErrorCodes.WRITE_REFUSED, "Refused")),
    } as unknown as ReturnType<typeof contextsModule.useMessageService>)
    const onSave = vi.fn()

    await submitEdit(onSave)

    await waitFor(() => expect(errorToast).toHaveBeenCalled())
    expect({
      errors: errorToast.mock.calls,
      infos: infoToast.mock.calls,
      saved: onSave.mock.calls,
      queued: await db.pendingOperations.toArray(),
    }).toEqual({ errors: [["Couldn't save your edit."]], infos: [], saved: [], queued: [] })
  })

  it("should warn before an edit exposes a share and save it with consent on Save anyway", async () => {
    const warningToast = vi.spyOn(toast, "warning").mockReturnValue("w1")
    const update = vi
      .fn()
      .mockRejectedValueOnce(new ApiError(409, ShareErrorCodes.PRIVACY_CONFIRMATION_REQUIRED, "Confirm"))
      .mockResolvedValueOnce({})
    vi.spyOn(contextsModule, "useMessageService").mockReturnValue({
      update,
    } as unknown as ReturnType<typeof contextsModule.useMessageService>)
    const onSave = vi.fn()

    await submitEdit(onSave)

    await waitFor(() => expect(warningToast).toHaveBeenCalled())
    const [message, options] = warningToast.mock.calls[0] as [string, ToastOptions]
    expect({ message, action: options.action?.label, cancel: options.cancel?.label, saved: onSave.mock.calls }).toEqual(
      { message: SHARE_PRIVACY_WARNING_MESSAGE, action: "Save anyway", cancel: "Cancel", saved: [] }
    )

    options.action?.onClick?.({} as never)

    await waitFor(() => expect(onSave).toHaveBeenCalled())
    expect(update.mock.calls).toEqual([
      ["ws_1", "msg_1", { contentJson: editedContent }],
      ["ws_1", "msg_1", { contentJson: editedContent, confirmedPrivacyWarning: true }],
    ])
  })

  it("should keep what the user typed while the save was in flight when the server refuses it", async () => {
    vi.spyOn(toast, "error").mockReturnValue("e3")
    const typedLater: JSONContent = {
      type: "doc",
      content: [{ type: "paragraph", content: [{ type: "text", text: "Edited again" }] }],
    }
    let refuse = () => {}
    const update = vi
      .fn()
      .mockImplementationOnce(
        () =>
          new Promise((_, reject) => {
            refuse = () => reject(new ApiError(403, StreamConnectionErrorCodes.WRITE_REFUSED, "Refused"))
          })
      )
      .mockResolvedValue(undefined)
    vi.spyOn(contextsModule, "useMessageService").mockReturnValue({
      update,
    } as unknown as ReturnType<typeof contextsModule.useMessageService>)
    const user = userEvent.setup()

    await submitEdit(vi.fn())
    fireEvent.change(screen.getByRole("textbox", { name: "Edit message" }), {
      target: { value: JSON.stringify(typedLater) },
    })
    refuse()
    await waitFor(() => expect(screen.getByRole("button", { name: "Save" })).toBeEnabled())
    await user.click(screen.getByRole("button", { name: "Save" }))

    await waitFor(() => expect(update).toHaveBeenCalledTimes(2))
    expect(update.mock.calls.map(([, , body]) => body)).toEqual([
      { contentJson: editedContent },
      { contentJson: typedLater },
    ])
  })

  it("should ask about what the form shows when the server refuses a save the user kept typing over", async () => {
    const warningToast = vi.spyOn(toast, "warning").mockReturnValue("w7")
    const dismiss = vi.spyOn(toast, "dismiss").mockReturnValue("w7")
    const typedLater: JSONContent = {
      type: "doc",
      content: [{ type: "paragraph", content: [{ type: "text", text: "Edited again" }] }],
    }
    let refuse = () => {}
    const update = vi
      .fn()
      .mockImplementationOnce(
        () =>
          new Promise((_, reject) => {
            refuse = () => reject(new ApiError(409, ShareErrorCodes.PRIVACY_CONFIRMATION_REQUIRED, "Confirm"))
          })
      )
      .mockResolvedValue({})
    vi.spyOn(contextsModule, "useMessageService").mockReturnValue({
      update,
    } as unknown as ReturnType<typeof contextsModule.useMessageService>)
    const onSave = vi.fn()

    await submitEdit(onSave)
    fireEvent.change(screen.getByRole("textbox", { name: "Edit message" }), {
      target: { value: JSON.stringify(typedLater) },
    })
    refuse()
    await waitFor(() => expect(warningToast).toHaveBeenCalled())
    expect(dismiss).not.toHaveBeenCalled()
    ;(warningToast.mock.calls[0][1] as ToastOptions).action?.onClick?.({} as never)

    await waitFor(() => expect(onSave).toHaveBeenCalledOnce())
    expect(update.mock.calls.map(([, , body]) => body)).toEqual([
      { contentJson: editedContent },
      { contentJson: typedLater, confirmedPrivacyWarning: true },
    ])
  })

  it("should queue the edit and close the form when the request fails without a server verdict", async () => {
    const errorToast = vi.spyOn(toast, "error").mockReturnValue("e2")
    const infoToast = vi.spyOn(toast, "info").mockReturnValue("i2")
    vi.spyOn(contextsModule, "useMessageService").mockReturnValue({
      update: vi.fn().mockRejectedValue(new TypeError("Failed to fetch")),
    } as unknown as ReturnType<typeof contextsModule.useMessageService>)
    const onSave = vi.fn()

    await submitEdit(onSave)

    await waitFor(() => expect(onSave).toHaveBeenCalledOnce())
    expect({
      errors: errorToast.mock.calls,
      infos: infoToast.mock.calls,
      queued: (await db.pendingOperations.toArray()).map(({ type, payload }) => ({ type, payload })),
    }).toEqual({
      errors: [],
      infos: [["Edit queued — will be saved when back online"]],
      queued: [{ type: "edit_message", payload: { messageId: "msg_1", contentJson: editedContent } }],
    })
  })
})

describe("MessageEditForm audience question", () => {
  const revealWarning: ComposerSendWarning = {
    warning: {
      tone: "reveal",
      lead: { streamId: "stream_src", count: 2, sampleUserIds: [] },
      exposed: { reveal: ["stream_src"], unreachable: [] },
      convertibleStreamIds: ["stream_src"],
    },
    names: [],
    settled: true,
    targetKey: "stream:stream_1",
  }

  function renderAsking(props: Partial<React.ComponentProps<typeof MessageEditForm>> = {}) {
    spyOnExport(referenceAudienceModule, "useReferenceAudience").mockReturnValue(() => ({
      sendWarning: revealWarning,
      audienceByStreamId: new Map(),
      awaitSendWarning: null,
      sentReferenceKeys: new Set<string>(),
    }))
    const update = vi.fn().mockResolvedValue({})
    vi.spyOn(contextsModule, "useMessageService").mockReturnValue({
      update,
    } as unknown as ReturnType<typeof contextsModule.useMessageService>)
    renderForm(props)
    fireEvent.change(screen.getByRole("textbox", { name: "Edit message" }), {
      target: {
        value: JSON.stringify({
          type: "doc",
          content: [{ type: "paragraph", content: [{ type: "text", text: "Edited" }] }],
        }),
      },
    })
    return update
  }

  it("should ask before saving an edit that reveals a share and save it with consent from the question", async () => {
    const user = userEvent.setup()
    const onSave = vi.fn()
    const update = renderAsking({ onSave })

    await user.click(screen.getByRole("button", { name: /^Save/ }))
    const asked = { question: !!screen.queryByTestId("send-ask"), updates: update.mock.calls.length }
    await user.click(within(screen.getByTestId("send-ask")).getByRole("button", { name: "Save" }))

    await waitFor(() => expect(onSave).toHaveBeenCalled())
    expect({ asked, update: update.mock.calls }).toEqual({
      asked: { question: true, updates: 0 },
      update: [["ws_1", "msg_1", { contentJson: expect.anything(), confirmedPrivacyWarning: true }]],
    })
  })
})

describe("MessageEditForm keeps an unsaved edit", () => {
  const editedContent: JSONContent = {
    type: "doc",
    content: [{ type: "paragraph", content: [{ type: "text", text: "Edited" }] }],
  }

  function typeEdit() {
    fireEvent.change(screen.getByTestId("rich-editor"), { target: { value: JSON.stringify(editedContent) } })
  }

  function shownText(): string {
    return (screen.getByTestId("rich-editor") as HTMLTextAreaElement).value
  }

  function streamIsEncrypted(e2eEnabled: boolean) {
    vi.spyOn(streamStoreModule, "useStreamFromStore").mockReturnValue({
      id: "stream_1",
      e2eEnabled,
    } as unknown as ReturnType<typeof streamStoreModule.useStreamFromStore>)
  }

  beforeEach(() => {
    localStorage.clear()
    setStorageAccount("workos_usr_1")
    streamIsEncrypted(false)
  })

  it("should bring the edit back marked as restored, and put the message's text back when it is discarded", async () => {
    const user = userEvent.setup()
    const first = renderForm()
    expect(screen.queryByText("Unsaved changes restored")).toBeNull()
    typeEdit()
    first.unmount()

    const second = renderForm()
    const restored = { text: shownText(), marked: screen.queryByText("Unsaved changes restored") !== null }
    await user.click(screen.getByRole("button", { name: "Discard restored changes" }))
    const discarded = { text: shownText(), marked: screen.queryByText("Unsaved changes restored") !== null }
    second.unmount()
    renderForm()

    expect({ restored, discarded, reopened: shownText() }).toEqual({
      restored: { text: expect.stringContaining("Edited"), marked: true },
      discarded: { text: expect.stringContaining("Hello world"), marked: false },
      reopened: expect.stringContaining("Hello world"),
    })
  })

  it("should ask before Escape throws away a changed edit, and forget it once discarded", async () => {
    const user = userEvent.setup()
    const onCancel = vi.fn()
    const { unmount } = renderForm({ onCancel })
    typeEdit()

    fireEvent.keyDown(document, { key: "Escape" })
    const asked = {
      question: screen.getByText("Discard your changes?") !== null,
      cancelled: onCancel.mock.calls.length,
    }
    await user.click(screen.getByRole("button", { name: "Discard" }))
    unmount()
    renderForm()

    expect({ asked, cancelled: onCancel.mock.calls.length, reopened: shownText() }).toEqual({
      asked: { question: true, cancelled: 0 },
      cancelled: 1,
      reopened: expect.stringContaining("Hello world"),
    })
  })

  it("should forget the edit once it is saved", async () => {
    const onSave = vi.fn()
    const { unmount } = renderForm({ onSave })
    typeEdit()
    fireEvent.keyDown(screen.getByTestId("rich-editor"), { key: "Enter" })
    await waitFor(() => expect(onSave).toHaveBeenCalledOnce())
    unmount()

    renderForm()

    expect(shownText()).toContain("Hello world")
  })

  it("should keep text typed while the save was in flight once the save lands", async () => {
    let land = () => {}
    vi.spyOn(contextsModule, "useMessageService").mockReturnValue({
      update: vi.fn(() => new Promise<void>((resolve) => (land = resolve))),
    } as unknown as ReturnType<typeof contextsModule.useMessageService>)
    const onSave = vi.fn()
    const { unmount } = renderForm({ onSave })
    typeEdit()
    fireEvent.keyDown(screen.getByTestId("rich-editor"), { key: "Enter" })
    fireEvent.change(screen.getByTestId("rich-editor"), {
      target: {
        value: JSON.stringify({
          type: "doc",
          content: [{ type: "paragraph", content: [{ type: "text", text: "Edited again" }] }],
        }),
      },
    })
    land()
    await waitFor(() => expect(onSave).toHaveBeenCalledOnce())
    unmount()

    renderForm()

    expect(shownText()).toContain("Edited again")
  })

  it("should not keep an edit to an encrypted stream on the device", () => {
    streamIsEncrypted(true)
    const { unmount } = renderForm()
    typeEdit()
    unmount()

    renderForm()

    expect({ shown: shownText(), stored: localStorage.length }).toEqual({
      shown: expect.stringContaining("Hello world"),
      stored: 0,
    })
  })
})
