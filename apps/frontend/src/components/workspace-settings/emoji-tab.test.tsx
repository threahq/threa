import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { Socket } from "socket.io-client"
import { toast } from "sonner"
import { act, screen, spyOnExport, userEvent, waitFor, within } from "@/test"
import {
  CUSTOM_EMOJI_MAX_FILE_BYTES,
  type EmojiEntry,
  type EmojiImport,
  type EmojiImportItem,
  type EmojiImportItemStatus,
  type WorkspaceBootstrap,
} from "@threahq/types"
import { workspaceKeys } from "@/hooks/use-workspaces"
import * as contextsModule from "@/contexts"
import { ApiError, customEmojisApi } from "@/api"
import * as emojiModule from "@/hooks/use-workspace-emoji"
import * as customEmojiModule from "@/hooks/use-custom-emoji"
import * as actorsModule from "@/hooks/use-actors"
import * as formattedDateModule from "@/hooks/use-formatted-date"
import { EmojiTab } from "./emoji-tab"
import { renderWorkspaceSettings } from "./test-harness"

function custom(shortcode: string, createdBy: string): EmojiEntry {
  return {
    shortcode,
    emoji: `:${shortcode}:`,
    type: "custom",
    group: "custom",
    order: 0,
    aliases: [shortcode],
    id: `emoji_${shortcode}`,
    imageUrl: `https://cdn.example/${shortcode}.webp`,
    createdBy,
    createdAt: "2026-11-02T10:00:00Z",
  }
}

const SMILE: EmojiEntry = {
  shortcode: "smile",
  emoji: "😄",
  type: "native",
  group: "people",
  order: 1,
  aliases: ["smile"],
}
const MINE = custom("blob_wave", "usr_me")
const THEIRS = custom("approved", "usr_other")
const NAMES: Record<string, string> = { usr_me: "Ada Example", usr_other: "Lin Sample" }

function viewer(role: "member" | "guest") {
  spyOnExport(customEmojiModule, "useCustomEmojiViewer").mockReturnValue(() => ({
    known: true,
    userId: role === "guest" ? "usr_guest" : "usr_me",
    canAdd: role !== "guest",
  }))
}

function png(name: string, size = 64, type = "image/png"): File {
  const file = new File([new Uint8Array(8)], name, { type })
  Object.defineProperty(file, "size", { value: size })
  return file
}

function renderTab(permissions: string[] = [], route = "/?settings=workspace-emoji") {
  const result = renderWorkspaceSettings(<EmojiTab workspaceId="ws_1" />, {
    permissions: permissions as never,
    route,
  })
  result.queryClient.setQueryData<WorkspaceBootstrap>(workspaceKeys.bootstrap("ws_1"), (old) =>
    old ? { ...old, emojis: [] } : old
  )
  return result
}

async function openDialogWith(user: ReturnType<typeof userEvent.setup>, files: File[]) {
  await user.click(screen.getByRole("button", { name: "New emoji" }))
  const dialog = await screen.findByRole("dialog", { name: "New emoji" })
  const input = document.querySelector<HTMLInputElement>('input[type="file"]')!
  await user.upload(input, files)
  return dialog
}

function nameInputs(dialog: HTMLElement) {
  return within(dialog).getAllByRole("textbox", { name: /^Name for / }) as HTMLInputElement[]
}

beforeEach(() => {
  const emojis = [SMILE, MINE, THEIRS]
  spyOnExport(emojiModule, "useWorkspaceEmoji").mockReturnValue((() => ({
    emojis,
    emojiWeights: {},
    getEmoji: (shortcode: string) => emojis.find((e) => e.shortcode === shortcode),
  })) as never)
  spyOnExport(actorsModule, "useActors").mockReturnValue((() => ({
    getActorName: (id: string | null) => (id && NAMES[id]) || "Unknown",
  })) as never)
  vi.spyOn(formattedDateModule, "useFormattedDate").mockReturnValue({
    formatDate: () => "2026-11-02",
  } as never)
  let next = 0
  URL.createObjectURL = vi.fn(() => `blob:preview-${next++}`)
  URL.revokeObjectURL = vi.fn()
})

afterEach(() => vi.restoreAllMocks())

describe("EmojiTab", () => {
  it("lists custom emoji by name with who added them, and offers removal only on the viewer's own", () => {
    viewer("member")
    renderTab()
    const rows = screen.getAllByRole("listitem").map((row) => row.textContent)
    expect({
      rows,
      remove: screen.queryAllByRole("button", { name: /^Remove/ }).map((b) => b.getAttribute("aria-label")),
      add: screen.queryByRole("button", { name: "New emoji" }) !== null,
    }).toEqual({
      rows: [":approved:Lin Sample · 2026-11-02", ":blob_wave:Ada Example · 2026-11-02"],
      remove: ["Remove :blob_wave:"],
      add: true,
    })
  })

  it("shows why a row can't be added and blocks submitting", async () => {
    viewer("member")
    const user = userEvent.setup({ applyAccept: false })
    renderTab()
    const dialog = await openDialogWith(user, [
      png("smile.png"),
      png("approved.png"),
      png("twin.png"),
      png("twin.webp", 64, "image/webp"),
      png("huge.png", CUSTOM_EMOJI_MAX_FILE_BYTES + 1),
      png("notes.pdf", 64, "application/pdf"),
      png("fine.png"),
    ])
    const inputs = nameInputs(dialog)
    await user.clear(inputs[6])
    await user.type(inputs[6], "Bad Name")
    const errorOf = (input: HTMLInputElement) => {
      const id = input.getAttribute("aria-describedby")
      return id ? document.getElementById(id)?.textContent : null
    }
    expect({
      errors: inputs.map(errorOf),
      submitDisabled: within(dialog).getByRole("button", { name: "Add" }).hasAttribute("disabled"),
    }).toEqual({
      errors: [
        ":smile: is a built-in emoji.",
        "This name is taken.",
        "Another image here has this name.",
        "Another image here has this name.",
        "Images can be up to 50 MB.",
        "Use a PNG, JPEG, GIF or WebP image.",
        "Use lowercase letters, digits, _, + or -.",
      ],
      submitDisabled: true,
    })
  })

  it("keeps a row the server refuses, with its reason, while the others are added", async () => {
    viewer("member")
    const create = vi.spyOn(customEmojisApi, "create").mockImplementation(async (_ws, { name }) => {
      if (name === "taken_late") throw new ApiError(409, "EMOJI_NAME_TAKEN", "Emoji name already in use")
      return custom(name, "usr_me")
    })
    const user = userEvent.setup()
    renderTab()
    const dialog = await openDialogWith(user, [png("party_parrot.png"), png("taken_late.png")])
    await user.click(within(dialog).getByRole("button", { name: "Add" }))

    await waitFor(() => expect(nameInputs(dialog)).toHaveLength(1))
    const [left] = nameInputs(dialog)
    expect({
      calls: create.mock.calls.map((call) => call[1].name),
      left: left.value,
      reason: document.getElementById(left.getAttribute("aria-describedby")!)?.textContent,
      open: screen.queryByRole("dialog", { name: "New emoji" }) !== null,
    }).toEqual({ calls: ["party_parrot", "taken_late"], left: "taken_late", reason: "This name is taken.", open: true })
  })

  it("removes an emoji after confirming", async () => {
    viewer("member")
    const remove = vi.spyOn(customEmojisApi, "delete").mockResolvedValue(undefined)
    const user = userEvent.setup()
    renderTab()
    await user.click(screen.getByRole("button", { name: "Remove :blob_wave:" }))
    const confirm = await screen.findByRole("alertdialog")
    await user.click(within(confirm).getByRole("button", { name: "Remove" }))
    await waitFor(() => expect(remove).toHaveBeenCalled())
    expect(remove.mock.calls).toEqual([["ws_1", "emoji_blob_wave"]])
  })
})

const IMPORT_ID = "emoji_import_1"
const IMPORT: EmojiImport = {
  id: IMPORT_ID,
  workspaceId: "ws_1",
  sourceUrl: "https://github.com/octo-example/emoji-pack",
  status: "review",
  failureCode: null,
  foundCount: 3,
  goneEmojiIds: [],
  createdAt: "2026-12-05T10:00:00Z",
}

function importItem(
  position: number,
  name: string,
  status: EmojiImportItemStatus,
  failureCode: string | null = null
): EmojiImportItem {
  const hasImage = status === "staged" || status === "imported"
  return {
    emojiId: `custom_emoji_${name}`,
    importId: IMPORT_ID,
    position,
    sourceRef: `emoji/${name}.png`,
    name,
    status,
    failureCode,
    imageUrl: hasImage ? `https://cdn.example/import/${name}.webp` : null,
    replacesEmojiId: null,
    skippedBefore: false,
  }
}

type SocketHandler = (payload: unknown) => void

function fakeSocket() {
  const handlers = new Map<string, Set<SocketHandler>>()
  const socket = {
    on: (event: string, handler: SocketHandler) => {
      handlers.set(event, (handlers.get(event) ?? new Set()).add(handler))
      return socket
    },
    off: (event: string, handler: SocketHandler) => {
      handlers.get(event)?.delete(handler)
      return socket
    },
  }
  vi.spyOn(contextsModule, "useSocket").mockReturnValue(socket as unknown as Socket)
  return (event: string, payload: unknown) =>
    act(() => {
      for (const handler of handlers.get(event) ?? []) handler(payload)
    })
}

async function openImport(items: EmojiImportItem[]) {
  vi.spyOn(customEmojisApi, "getImport").mockResolvedValue({ import: IMPORT, items })
  renderTab([], `/?settings=workspace-emoji&emoji-import=${IMPORT_ID}`)
  const dialog = await screen.findByRole("dialog", { name: "Import pack" })
  await within(dialog).findAllByRole("textbox", { name: /^Name for / })
  return dialog
}

describe("EmojiTab pack import", () => {
  it("should open the review of the new import when a link is submitted", async () => {
    viewer("member")
    fakeSocket()
    const create = vi
      .spyOn(customEmojisApi, "createImport")
      .mockResolvedValue({ ...IMPORT, status: "reading", foundCount: null })
    vi.spyOn(customEmojisApi, "getImport").mockResolvedValue({
      import: IMPORT,
      items: [importItem(0, "party_parrot", "pending"), importItem(1, "blob_dance", "staged")],
    })
    const user = userEvent.setup()
    renderTab()

    await user.click(screen.getByRole("link", { name: "Import pack" }))
    const dialog = await screen.findByRole("dialog", { name: "Import pack" })
    await user.type(within(dialog).getByLabelText("Pack link"), IMPORT.sourceUrl)
    await user.click(within(dialog).getByRole("button", { name: "Import" }))

    await within(dialog).findAllByRole("textbox", { name: /^Name for / })
    expect({
      created: create.mock.calls,
      location: screen.getByTestId("location").textContent,
      names: nameInputs(dialog).map((input) => input.value),
    }).toEqual({
      created: [["ws_1", IMPORT.sourceUrl]],
      location: `?settings=workspace-emoji&emoji-import=${IMPORT_ID}`,
      names: ["party_parrot", "blob_dance"],
    })
  })

  it("should read the import again when an update arrives during its first fetch", async () => {
    viewer("member")
    const fire = fakeSocket()
    type State = Awaited<ReturnType<typeof customEmojisApi.getImport>>
    let answerFirst!: (state: State) => void
    const getImport = vi
      .spyOn(customEmojisApi, "getImport")
      .mockImplementationOnce(() => new Promise<State>((resolve) => (answerFirst = resolve)))
      .mockResolvedValue({ import: IMPORT, items: [importItem(0, "party_parrot", "staged")] })
    renderTab([], `/?settings=workspace-emoji&emoji-import=${IMPORT_ID}`)
    const dialog = await screen.findByRole("dialog", { name: "Import pack" })
    await waitFor(() => expect(getImport).toHaveBeenCalled())

    await fire("emoji_import:updated", {
      workspaceId: "ws_1",
      authorId: "usr_me",
      import: IMPORT,
      items: [importItem(0, "party_parrot", "staged")],
    })
    answerFirst({ import: IMPORT, items: [importItem(0, "party_parrot", "pending")] })

    await waitFor(() =>
      expect(within(dialog).getByRole("button", { name: "Add 1" }).hasAttribute("disabled")).toBe(false)
    )
  })

  it("should keep a row ready when a read from before its update lands after it", async () => {
    viewer("member")
    const fire = fakeSocket()
    type State = Awaited<ReturnType<typeof customEmojisApi.getImport>>
    let answerSecond!: (state: State) => void
    const getImport = vi
      .spyOn(customEmojisApi, "getImport")
      .mockResolvedValueOnce({ import: IMPORT, items: [importItem(0, "party_parrot", "pending")] })
      .mockImplementationOnce(() => new Promise<State>((resolve) => (answerSecond = resolve)))
    const { queryClient } = renderTab([], `/?settings=workspace-emoji&emoji-import=${IMPORT_ID}`)
    const dialog = await screen.findByRole("dialog", { name: "Import pack" })
    await within(dialog).findAllByRole("textbox", { name: /^Name for / })
    void queryClient.invalidateQueries({ queryKey: customEmojiModule.emojiImportKeys.detail("ws_1", IMPORT_ID) })
    await waitFor(() => expect(getImport).toHaveBeenCalledTimes(2))

    await fire("emoji_import:updated", {
      workspaceId: "ws_1",
      authorId: "usr_me",
      import: IMPORT,
      items: [importItem(0, "party_parrot", "staged")],
    })
    answerSecond({
      import: IMPORT,
      items: [importItem(0, "party_parrot", "pending"), importItem(1, "cat_jam", "staged")],
    })

    await waitFor(() =>
      expect(within(dialog).getByRole("button", { name: "Add 2" }).hasAttribute("disabled")).toBe(false)
    )
  })

  it("should read the import again when the server refuses a confirm", async () => {
    viewer("member")
    fakeSocket()
    vi.spyOn(customEmojisApi, "confirmImport").mockRejectedValue(
      new ApiError(409, "EMOJI_IMPORT_NOT_READY", "These emoji aren't ready to import")
    )
    const user = userEvent.setup()
    const dialog = await openImport([importItem(0, "party_parrot", "staged"), importItem(1, "cat_jam", "staged")])
    vi.spyOn(customEmojisApi, "getImport").mockResolvedValue({
      import: IMPORT,
      items: [importItem(0, "party_parrot", "imported"), importItem(1, "cat_jam", "staged")],
    })

    await user.click(within(dialog).getByRole("button", { name: "Add 2" }))

    await waitFor(() => expect(nameInputs(dialog).map((input) => input.value)).toEqual(["cat_jam"]))
    expect(within(dialog).getByRole("alert")).toHaveTextContent("Some of these aren't ready yet. Try again.")
  })

  it("should show why a row failed and leave it out of what is confirmed", async () => {
    viewer("member")
    fakeSocket()
    const confirm = vi.spyOn(customEmojisApi, "confirmImport").mockResolvedValue({
      import: IMPORT,
      items: [importItem(0, "broken", "failed", "EMOJI_IMAGE_INVALID"), importItem(1, "blob_dance", "imported")],
      emojis: [],
      removedEmojiIds: [],
    })
    const user = userEvent.setup()
    const dialog = await openImport([
      importItem(0, "broken", "failed", "EMOJI_IMAGE_INVALID"),
      importItem(1, "blob_dance", "staged"),
    ])
    const failedInput = within(dialog).getByRole("textbox", { name: "Name for emoji/broken.png" })
    expect({
      reason: document.getElementById(failedInput.getAttribute("aria-describedby")!)?.textContent,
      editable: !failedInput.hasAttribute("disabled"),
    }).toEqual({ reason: "This image couldn't be read.", editable: false })

    await user.click(within(dialog).getByRole("button", { name: "Add 1" }))
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Import pack" })).toBeNull())
    expect(confirm.mock.calls).toEqual([
      ["ws_1", IMPORT_ID, { items: [{ emojiId: "custom_emoji_blob_dance", name: "blob_dance" }], remove: [] }],
    ])
  })

  it("should hold the added emoji when the review closes, before any event from the server", async () => {
    viewer("member")
    fakeSocket()
    const added = custom("party_parrot", "usr_me")
    vi.spyOn(customEmojisApi, "confirmImport").mockResolvedValue({
      import: IMPORT,
      items: [importItem(0, "party_parrot", "imported")],
      emojis: [added],
      removedEmojiIds: [],
    })
    vi.spyOn(customEmojisApi, "getImport").mockResolvedValue({
      import: IMPORT,
      items: [importItem(0, "party_parrot", "staged")],
    })
    const user = userEvent.setup()
    const { queryClient } = renderTab([], `/?settings=workspace-emoji&emoji-import=${IMPORT_ID}`)
    const dialog = await screen.findByRole("dialog", { name: "Import pack" })
    await within(dialog).findAllByRole("textbox", { name: /^Name for / })

    await user.click(within(dialog).getByRole("button", { name: "Add 1" }))
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Import pack" })).toBeNull())

    expect(queryClient.getQueryData<WorkspaceBootstrap>(workspaceKeys.bootstrap("ws_1"))?.emojis).toEqual([added])
  })

  it("should confirm the edited names without the removed rows", async () => {
    viewer("member")
    fakeSocket()
    const confirm = vi
      .spyOn(customEmojisApi, "confirmImport")
      .mockResolvedValue({ import: IMPORT, items: [], emojis: [], removedEmojiIds: [] })
    const user = userEvent.setup()
    const dialog = await openImport([
      importItem(0, "party_parrot", "staged"),
      importItem(1, "blob_dance", "staged"),
      importItem(2, "cat_jam", "staged"),
    ])

    const parrot = within(dialog).getByRole("textbox", { name: "Name for emoji/party_parrot.png" })
    await user.clear(parrot)
    await user.type(parrot, "parrot")
    await user.click(within(dialog).getByRole("button", { name: "Remove emoji/blob_dance.png" }))
    await user.click(within(dialog).getByRole("button", { name: "Add 2" }))

    await waitFor(() => expect(confirm).toHaveBeenCalled())
    expect(confirm.mock.calls).toEqual([
      [
        "ws_1",
        IMPORT_ID,
        {
          items: [
            { emojiId: "custom_emoji_party_parrot", name: "parrot" },
            { emojiId: "custom_emoji_cat_jam", name: "cat_jam" },
          ],
          remove: [],
        },
      ],
    ])
  })

  it("should list only the images matching by name or by file, and still add the hidden ones, when filtered", async () => {
    viewer("member")
    fakeSocket()
    const confirm = vi
      .spyOn(customEmojisApi, "confirmImport")
      .mockResolvedValue({ import: IMPORT, items: [], emojis: [], removedEmojiIds: [] })
    const user = userEvent.setup()
    const names = Array.from({ length: 13 }, (_, index) => `blob_${index}`)
    const dialog = await openImport([
      ...names.map((name, index) => importItem(index, name, "staged")),
      { ...importItem(13, "cat_file", "staged"), name: "kitty" },
    ])
    const parrot = within(dialog).getByRole("textbox", { name: "Name for emoji/blob_0.png" })
    await user.clear(parrot)
    await user.type(parrot, "parrot")

    await user.type(within(dialog).getByRole("searchbox", { name: "Filter images" }), ":CAT")
    const byFile = nameInputs(dialog).map((input) => input.value)
    await user.clear(within(dialog).getByRole("searchbox", { name: "Filter images" }))
    await user.type(within(dialog).getByRole("searchbox", { name: "Filter images" }), "parrot")
    const byName = nameInputs(dialog).map((input) => input.value)
    await user.click(within(dialog).getByRole("button", { name: "Add 14" }))

    await waitFor(() => expect(confirm).toHaveBeenCalled())
    expect({ byFile, byName, items: confirm.mock.calls[0][2].items.map((item) => item.name) }).toEqual({
      byFile: ["kitty"],
      byName: ["parrot"],
      items: ["parrot", ...names.slice(1), "kitty"],
    })
  })

  it("should keep a row whose name was taken, with the reason, while the rest leave", async () => {
    viewer("member")
    fakeSocket()
    vi.spyOn(customEmojisApi, "confirmImport").mockResolvedValue({
      import: IMPORT,
      items: [importItem(0, "party_parrot", "imported"), importItem(1, "cat_jam", "staged", "EMOJI_NAME_TAKEN")],
      emojis: [],
      removedEmojiIds: [],
    })
    const user = userEvent.setup()
    const dialog = await openImport([importItem(0, "party_parrot", "staged"), importItem(1, "cat_jam", "staged")])
    await user.click(within(dialog).getByRole("button", { name: "Add 2" }))

    await waitFor(() => expect(nameInputs(dialog)).toHaveLength(1))
    const [left] = nameInputs(dialog)
    expect({
      left: left.value,
      reason: document.getElementById(left.getAttribute("aria-describedby")!)?.textContent,
      count: within(dialog).queryByText("1 image") !== null,
      open: screen.queryByRole("dialog", { name: "Import pack" }) !== null,
    }).toEqual({ left: "cat_jam", reason: "This name is taken.", count: true, open: true })

    await user.type(left, "_2")
    expect(left.getAttribute("aria-describedby")).toBeNull()
  })
})

const PACK = {
  url: "https://github.com/acme/emoji-pack/tree/main",
  repository: { owner: "acme", name: "emoji-pack", path: "" },
}

function packed(shortcode: string, createdBy: string): EmojiEntry {
  return { ...custom(shortcode, createdBy), pack: PACK }
}

function listEmojis(emojis: EmojiEntry[]) {
  spyOnExport(emojiModule, "useWorkspaceEmoji").mockReturnValue((() => ({
    emojis,
    emojiWeights: {},
    getEmoji: (shortcode: string) => emojis.find((e) => e.shortcode === shortcode),
  })) as never)
}

/** A pack read again: `kitty` as it was, `kitty_nod` changed, `kitty_jam` new, `kitty_nap` passed over before, `kitty_old` gone. */
async function openRecheck(uploader: string) {
  const emojis = [packed("kitty", uploader), packed("kitty_nod", uploader), packed("kitty_old", uploader)]
  const [kitty, nod, old] = emojis
  listEmojis(emojis)
  vi.spyOn(customEmojisApi, "getImport").mockResolvedValue({
    import: { ...IMPORT, goneEmojiIds: [old.id!] },
    items: [
      { ...importItem(0, "kitty", "unchanged"), replacesEmojiId: kitty.id! },
      { ...importItem(1, "kitty_nod", "staged"), replacesEmojiId: nod.id! },
      importItem(2, "kitty_jam", "staged"),
      { ...importItem(3, "kitty_nap", "staged"), skippedBefore: true },
    ],
  })
  const rendered = renderTab([], `/?settings=workspace-emoji&emoji-import=${IMPORT_ID}`)
  rendered.queryClient.setQueryData<WorkspaceBootstrap>(workspaceKeys.bootstrap("ws_1"), (old) =>
    old ? { ...old, emojis } : old
  )
  const dialog = await screen.findByRole("dialog", { name: "Import pack" })
  await within(dialog).findAllByRole("region")
  return { ...rendered, dialog, kitty, nod, old }
}

/** Each section of the review by its heading: the names it can add, its boxes with their state, what it can take in. */
function reviewOf(dialog: HTMLElement) {
  return Object.fromEntries(
    within(dialog)
      .getAllByRole("region")
      .map((section) => [
        within(section).getByRole("heading").textContent,
        {
          names: within(section)
            .queryAllByRole("textbox")
            .map((input) => (input as HTMLInputElement).value),
          boxes: within(section)
            .queryAllByRole("checkbox")
            .map((box) => [
              box.getAttribute("aria-label"),
              box.getAttribute("aria-checked"),
              box.hasAttribute("disabled") ? "disabled" : "enabled",
            ]),
          takeIn: within(section)
            .queryAllByRole("button", { name: /^Add / })
            .map((button) => button.getAttribute("aria-label")),
        },
      ])
  )
}

describe("EmojiTab pack re-check", () => {
  it("should select new and changed files, leave skipped files and gone emoji out, and confirm what the viewer settles on", async () => {
    viewer("member")
    fakeSocket()
    const confirm = vi
      .spyOn(customEmojisApi, "confirmImport")
      .mockResolvedValue({ import: IMPORT, items: [], emojis: [], removedEmojiIds: [] })
    const user = userEvent.setup()
    const { dialog, old } = await openRecheck("usr_me")

    const none = { names: [], boxes: [], takeIn: [] }
    expect({
      review: reviewOf(dialog),
      count: within(dialog).queryByText("3 images · 1 unchanged") !== null,
      submit: within(dialog).queryByRole("button", { name: "Apply 2 changes" }) !== null,
    }).toEqual({
      review: {
        New1: { ...none, names: ["kitty_jam"] },
        Changed1: { ...none, boxes: [["Replace :kitty_nod:", "true", "enabled"]] },
        Skipped1: { ...none, takeIn: ["Add emoji/kitty_nap.png"] },
        "No longer in the pack1": { ...none, boxes: [["Remove :kitty_old:", "false", "enabled"]] },
      },
      count: true,
      submit: true,
    })

    await user.click(within(dialog).getByRole("button", { name: "Add emoji/kitty_nap.png" }))
    await user.click(within(dialog).getByRole("checkbox", { name: "Remove :kitty_old:" }))
    await user.click(within(dialog).getByRole("button", { name: "Apply 4 changes" }))

    await waitFor(() => expect(confirm).toHaveBeenCalled())
    expect(confirm.mock.calls).toEqual([
      [
        "ws_1",
        IMPORT_ID,
        {
          items: [
            { emojiId: "custom_emoji_kitty_jam", name: "kitty_jam" },
            { emojiId: "custom_emoji_kitty_nap", name: "kitty_nap" },
            { emojiId: "custom_emoji_kitty_nod", name: "kitty_nod" },
          ],
          remove: [old.id],
        },
      ],
    ])
  })

  it("should hold the replaced image and drop the removed emoji when the review closes, before any event from the server", async () => {
    viewer("member")
    fakeSocket()
    const user = userEvent.setup()
    const { dialog, queryClient, kitty, nod, old } = await openRecheck("usr_me")
    const replaced = { ...nod, imageUrl: "https://cdn.example/import/kitty_nod.webp" }
    vi.spyOn(customEmojisApi, "confirmImport").mockResolvedValue({
      import: IMPORT,
      items: [],
      emojis: [replaced],
      removedEmojiIds: [old.id!],
    })

    await user.click(within(dialog).getByRole("checkbox", { name: "Remove :kitty_old:" }))
    await user.click(within(dialog).getByRole("button", { name: "Apply 3 changes" }))
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Import pack" })).toBeNull())

    expect(queryClient.getQueryData<WorkspaceBootstrap>(workspaceKeys.bootstrap("ws_1"))?.emojis).toEqual([
      kitty,
      replaced,
    ])
  })

  it("should not let a member replace or remove an emoji someone else added", async () => {
    viewer("member")
    fakeSocket()
    const { dialog } = await openRecheck("usr_other")

    const review = reviewOf(dialog)
    expect({
      changed: review.Changed1.boxes,
      gone: review["No longer in the pack1"].boxes,
      reasons: within(dialog).getAllByText("Only its uploader or an admin can change it.").length,
      submit: within(dialog).queryByRole("button", { name: "Add 1" }) !== null,
    }).toEqual({
      changed: [["Replace :kitty_nod:", "false", "disabled"]],
      gone: [["Remove :kitty_old:", "false", "disabled"]],
      reasons: 2,
      submit: true,
    })
  })

  it("should take no other check while a pack is being read, and open that pack's review when it answers", async () => {
    viewer("member")
    fakeSocket()
    const other = {
      url: "https://github.com/acme/other-pack/tree/main",
      repository: { ...PACK.repository, name: "other-pack" },
    }
    listEmojis([packed("kitty", "usr_me"), { ...custom("doggo", "usr_me"), pack: other }])
    let answer!: (created: EmojiImport) => void
    const create = vi
      .spyOn(customEmojisApi, "createImport")
      .mockReturnValue(new Promise((resolve) => (answer = resolve)))
    vi.spyOn(customEmojisApi, "getImport").mockResolvedValue({ import: IMPORT, items: [] })
    const user = userEvent.setup()
    renderTab()

    await user.click(screen.getByRole("button", { name: "Check acme/emoji-pack for updates" }))
    const waiting = screen.getByRole("button", { name: "Check acme/other-pack for updates" })
    const disabled = waiting.hasAttribute("disabled")
    await user.click(waiting)
    answer({ ...IMPORT, status: "reading", foundCount: null })

    await screen.findByRole("dialog", { name: "Import pack" })
    expect({ disabled, created: create.mock.calls, location: screen.getByTestId("location").textContent }).toEqual({
      disabled: true,
      created: [["ws_1", PACK.url]],
      location: `?settings=workspace-emoji&emoji-import=${IMPORT_ID}`,
    })
  })
})

function renderPacks(emojis: EmojiEntry[], permissions: string[] = []) {
  listEmojis(emojis)
  const rendered = renderTab(permissions)
  rendered.queryClient.setQueryData<WorkspaceBootstrap>(workspaceKeys.bootstrap("ws_1"), (old) =>
    old ? { ...old, emojis } : old
  )
  return rendered
}

type User = ReturnType<typeof userEvent.setup>

/** The items of the acme pack's actions menu, left open. */
async function packActions(user: User): Promise<string[]> {
  await user.click(screen.getByRole("button", { name: "Actions for acme/emoji-pack" }))
  await screen.findByRole("menu")
  return screen.getAllByRole("menuitem").map((item) => item.textContent ?? "")
}

async function askToRemovePack(user: User): Promise<HTMLElement> {
  await packActions(user)
  await user.click(screen.getByRole("menuitem", { name: "Remove pack" }))
  return screen.findByRole("alertdialog")
}

describe("EmojiTab pack removal and filter", () => {
  it("should remove every emoji of a pack from its heading when confirmed, before any event from the server", async () => {
    viewer("member")
    fakeSocket()
    const emojis = [MINE, packed("kitty", "usr_me"), packed("nod", "usr_me")]
    const { queryClient } = renderPacks(emojis)
    const removePack = vi.spyOn(customEmojisApi, "removePack").mockResolvedValue(["emoji_kitty", "emoji_nod"])
    const user = userEvent.setup()

    const confirm = await askToRemovePack(user)
    const text = confirm.textContent
    await user.click(within(confirm).getByRole("button", { name: "Remove" }))

    await waitFor(() =>
      expect(queryClient.getQueryData<WorkspaceBootstrap>(workspaceKeys.bootstrap("ws_1"))?.emojis).toEqual([MINE])
    )
    expect({ calls: removePack.mock.calls, text }).toEqual({
      calls: [["ws_1", PACK.url]],
      text: "Remove acme/emoji-pack?Its 2 emoji will be removed. Messages that use a removed emoji show its name as text. Reactions and statuses show a placeholder.CancelRemove",
    })
  })

  it("should keep the pack and say why when the server refuses its removal", async () => {
    viewer("member")
    const emojis = [packed("kitty", "usr_me")]
    const { queryClient } = renderPacks(emojis)
    vi.spyOn(customEmojisApi, "removePack").mockRejectedValue(
      new ApiError(403, "EMOJI_CHANGE_FORBIDDEN", "Not allowed")
    )
    const toastError = vi.spyOn(toast, "error")
    const user = userEvent.setup()

    const confirm = await askToRemovePack(user)
    await user.click(within(confirm).getByRole("button", { name: "Remove" }))

    await waitFor(() => expect(toastError).toHaveBeenCalled())
    expect({
      toasts: toastError.mock.calls.map((call) => call[0]),
      emojis: queryClient.getQueryData<WorkspaceBootstrap>(workspaceKeys.bootstrap("ws_1"))?.emojis,
    }).toEqual({ toasts: ["Only an emoji's uploader or an admin can change it."], emojis })
  })
})
