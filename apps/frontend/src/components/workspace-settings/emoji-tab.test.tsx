import { useSyncExternalStore } from "react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { Socket } from "socket.io-client"
import { toast } from "sonner"
import { act, cleanup, screen, spyOnExport, userEvent, waitFor, within } from "@/test"
import {
  CUSTOM_EMOJI_MAX_FILE_BYTES,
  WORKSPACE_PERMISSION_SCOPES,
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
const ADMIN = [WORKSPACE_PERMISSION_SCOPES.WORKSPACE_ADMIN]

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

  it("should list imported emoji under their pack with a link to it, and hide a pack's emoji while it is collapsed", async () => {
    viewer("member")
    const cats = {
      url: "https://github.com/acme/emoji-pack/tree/main/packs/cats",
      repository: { owner: "acme", name: "emoji-pack", path: "packs/cats" },
    }
    const elsewhere = { url: "https://packs.example.com/blobs/pack.json" }
    const emojis: EmojiEntry[] = [
      SMILE,
      MINE,
      { ...custom("kitty", "usr_me"), pack: cats },
      { ...custom("blob_nod", "usr_other"), pack: elsewhere },
      { ...custom("kitty_nod", "usr_other"), pack: cats },
    ]
    spyOnExport(emojiModule, "useWorkspaceEmoji").mockReturnValue((() => ({
      emojis,
      emojiWeights: {},
      getEmoji: (shortcode: string) => emojis.find((e) => e.shortcode === shortcode),
    })) as never)
    renderTab()

    const groups = () =>
      screen.getAllByRole("group").map((group) => ({
        heading: within(group).getByRole("heading").textContent,
        actions:
          within(group)
            .queryByRole("button", { name: /^Actions for/ })
            ?.getAttribute("aria-label") ?? null,
        emoji: within(group)
          .queryAllByRole("listitem")
          .map((row) => row.textContent),
      }))
    const uploaded = { heading: "Uploaded1", actions: null, emoji: [":blob_wave:Ada Example · 2026-11-02"] }
    const catsGroup = {
      heading: "acme/emoji-pack/packs/cats2",
      actions: "Actions for acme/emoji-pack",
      emoji: [":kitty:Ada Example · 2026-11-02", ":kitty_nod:Lin Sample · 2026-11-02"],
    }
    const elsewhereGroup = {
      heading: "packs.example.com/blobs/pack.json1",
      actions: "Actions for packs.example.com/blobs/pack.json",
      emoji: [":blob_nod:Lin Sample · 2026-11-02"],
    }
    expect(groups()).toEqual([uploaded, catsGroup, elsewhereGroup])

    const user = userEvent.setup()
    const linkOf = async (pack: string, item: string) => {
      await user.click(screen.getByRole("button", { name: `Actions for ${pack}` }))
      const href = (await screen.findByRole("menuitem", { name: item })).getAttribute("href")
      await user.keyboard("{Escape}")
      await waitFor(() => expect(screen.queryByRole("menu")).toBeNull())
      return href
    }
    expect({
      cats: await linkOf("acme/emoji-pack", "Open on GitHub"),
      elsewhere: await linkOf("packs.example.com/blobs/pack.json", "Open link"),
    }).toEqual({ cats: cats.url, elsewhere: elsewhere.url })

    const catsHeading = screen.getByRole("button", { name: /packs\/cats/ })
    await user.click(catsHeading)
    expect(groups()).toEqual([uploaded, { ...catsGroup, emoji: [] }, elsewhereGroup])

    await user.click(catsHeading)
    expect(groups()).toEqual([uploaded, catsGroup, elsewhereGroup])
  })

  it("should keep a pack collapsed when a filter that matched none of it is cleared", async () => {
    viewer("member")
    const cats = { url: "https://packs.example.com/cats.json" }
    const emojis: EmojiEntry[] = [
      { ...custom("kitty", "usr_me"), pack: cats },
      ...Array.from({ length: 12 }, (_, index) => custom(`blob_${index}`, "usr_me")),
    ]
    spyOnExport(emojiModule, "useWorkspaceEmoji").mockReturnValue((() => ({
      emojis,
      emojiWeights: {},
      getEmoji: (shortcode: string) => emojis.find((e) => e.shortcode === shortcode),
    })) as never)
    renderTab()

    const user = userEvent.setup()
    const catsRows = () =>
      within(screen.getByRole("group", { name: /cats\.json/ }))
        .queryAllByRole("listitem")
        .map((row) => row.textContent)
    await user.click(screen.getByRole("button", { name: /^packs\.example\.com\/cats\.json/ }))
    const filter = screen.getByRole("searchbox", { name: "Filter emoji" })
    await user.type(filter, "blob")
    expect(screen.queryByRole("group", { name: /cats\.json/ })).toBeNull()

    await user.clear(filter)
    expect(catsRows()).toEqual([])
  })

  it("lets an admin remove anyone's emoji", () => {
    viewer("member")
    renderTab(ADMIN)
    expect(screen.getAllByRole("button", { name: /^Remove/ }).map((b) => b.getAttribute("aria-label"))).toEqual([
      "Remove :approved:",
      "Remove :blob_wave:",
    ])
  })

  it("shows a guest the list without add or remove controls", () => {
    viewer("guest")
    renderTab()
    expect({
      rows: screen.getAllByRole("listitem").map((row) => row.textContent),
      add: screen.queryByRole("button", { name: "New emoji" }),
      remove: screen.queryAllByRole("button", { name: /^Remove/ }),
    }).toEqual({
      rows: [":approved:Lin Sample · 2026-11-02", ":blob_wave:Ada Example · 2026-11-02"],
      add: null,
      remove: [],
    })
  })

  it("prefills each chosen file's name from its filename", async () => {
    viewer("member")
    const user = userEvent.setup()
    renderTab()
    const dialog = await openDialogWith(user, [png("Party Parrot.png"), png("Cool.Cat!.GIF", 64, "image/gif")])
    expect(nameInputs(dialog).map((input) => input.value)).toEqual(["party_parrot", "cool_cat_"])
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

  it("lets a row the server refused be sent again as it is", async () => {
    viewer("member")
    let refuse = true
    const create = vi.spyOn(customEmojisApi, "create").mockImplementation(async (_ws, { name }) => {
      if (refuse) {
        refuse = false
        throw new ApiError(500, "INTERNAL_ERROR", "Storage unavailable")
      }
      return custom(name, "usr_me")
    })
    const user = userEvent.setup()
    renderTab()
    const dialog = await openDialogWith(user, [png("party_parrot.png")])
    await user.click(within(dialog).getByRole("button", { name: "Add" }))
    await within(dialog).findByText("Couldn't add this one. Try again.")
    await user.click(within(dialog).getByRole("button", { name: "Add" }))

    await waitFor(() => expect(screen.queryByRole("dialog", { name: "New emoji" })).toBeNull())
    expect(create.mock.calls.map((call) => call[1].name)).toEqual(["party_parrot", "party_parrot"])
  })

  it("closes the dialog once every row is added", async () => {
    viewer("member")
    vi.spyOn(customEmojisApi, "create").mockImplementation(async (_ws, { name }) => custom(name, "usr_me"))
    const user = userEvent.setup()
    renderTab()
    const dialog = await openDialogWith(user, [png("party_parrot.png")])
    await user.click(within(dialog).getByRole("button", { name: "Add" }))
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "New emoji" })).toBeNull())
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

function rowOf(dialog: HTMLElement, name: string) {
  return within(dialog)
    .getByRole("textbox", { name: `Name for emoji/${name}.png` })
    .closest("li")!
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

  it("should explain a link it can't import when the server refuses it", async () => {
    viewer("member")
    vi.spyOn(customEmojisApi, "createImport").mockRejectedValue(
      new ApiError(400, "EMOJI_IMPORT_SOURCE_UNSUPPORTED", "Unsupported link")
    )
    const user = userEvent.setup()
    renderTab([], "/?settings=workspace-emoji&emoji-import=new")
    const dialog = await screen.findByRole("dialog", { name: "Import pack" })
    await user.type(within(dialog).getByLabelText("Pack link"), "ftp://example.com/emoji.zip")
    await user.click(within(dialog).getByRole("button", { name: "Import" }))
    expect(await within(dialog).findByRole("alert")).toHaveTextContent(
      "Use a link to a GitHub repository, folder, pack manifest or image."
    )
  })

  it("should fill a row's image when an update for it arrives", async () => {
    viewer("member")
    const fire = fakeSocket()
    const dialog = await openImport([importItem(0, "party_parrot", "pending")])
    const row = rowOf(dialog, "party_parrot")
    expect({
      loading: row.querySelector('[data-slot="pending-emoji-image-loading"]') !== null,
      add: within(dialog).getByRole("button", { name: "Add 1" }).hasAttribute("disabled"),
    }).toEqual({ loading: true, add: true })

    await fire("emoji_import:updated", {
      workspaceId: "ws_1",
      authorId: "usr_me",
      import: IMPORT,
      items: [importItem(0, "party_parrot", "staged")],
    })

    await waitFor(() =>
      expect(row.querySelector("img")?.getAttribute("src")).toBe("https://cdn.example/import/party_parrot.webp")
    )
    expect(within(dialog).getByRole("button", { name: "Add 1" }).hasAttribute("disabled")).toBe(false)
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

  it("should load the list with one more read when updates keep arriving during its first fetch", async () => {
    viewer("member")
    const fire = fakeSocket()
    type State = Awaited<ReturnType<typeof customEmojisApi.getImport>>
    let answerFirst!: (state: State) => void
    const getImport = vi
      .spyOn(customEmojisApi, "getImport")
      .mockImplementationOnce(() => new Promise<State>((resolve) => (answerFirst = resolve)))
      .mockResolvedValue({
        import: IMPORT,
        items: [importItem(0, "party_parrot", "staged"), importItem(1, "cat_jam", "staged")],
      })
    renderTab([], `/?settings=workspace-emoji&emoji-import=${IMPORT_ID}`)
    const dialog = await screen.findByRole("dialog", { name: "Import pack" })
    await waitFor(() => expect(getImport).toHaveBeenCalled())

    const update = (item: EmojiImportItem) => ({
      workspaceId: "ws_1",
      authorId: "usr_me",
      import: IMPORT,
      items: [item],
    })
    await fire("emoji_import:updated", update(importItem(0, "party_parrot", "staged")))
    await fire("emoji_import:updated", update(importItem(1, "cat_jam", "staged")))
    expect(getImport).toHaveBeenCalledTimes(1)
    answerFirst({
      import: IMPORT,
      items: [importItem(0, "party_parrot", "pending"), importItem(1, "cat_jam", "pending")],
    })

    await waitFor(() =>
      expect(within(dialog).getByRole("button", { name: "Add 2" }).hasAttribute("disabled")).toBe(false)
    )
    expect(getImport).toHaveBeenCalledTimes(2)
  })

  it("should read once more when the socket reconnects during the first fetch", async () => {
    viewer("member")
    fakeSocket()
    let reconnects = 0
    const rerender = new Set<() => void>()
    const subscribe = (notify: () => void) => {
      rerender.add(notify)
      return () => rerender.delete(notify)
    }
    vi.spyOn(contextsModule, "useSocketReconnectCount").mockImplementation(() =>
      useSyncExternalStore(subscribe, () => reconnects)
    )
    type State = Awaited<ReturnType<typeof customEmojisApi.getImport>>
    let answerFirst!: (state: State) => void
    const getImport = vi
      .spyOn(customEmojisApi, "getImport")
      .mockImplementationOnce(() => new Promise<State>((resolve) => (answerFirst = resolve)))
      .mockResolvedValue({ import: IMPORT, items: [importItem(0, "party_parrot", "staged")] })
    renderTab([], `/?settings=workspace-emoji&emoji-import=${IMPORT_ID}`)
    const dialog = await screen.findByRole("dialog", { name: "Import pack" })
    await waitFor(() => expect(getImport).toHaveBeenCalled())

    act(() => {
      reconnects = 1
      for (const notify of rerender) notify()
    })
    expect(getImport).toHaveBeenCalledTimes(1)
    answerFirst({ import: IMPORT, items: [importItem(0, "party_parrot", "pending")] })

    await waitFor(() =>
      expect(within(dialog).getByRole("button", { name: "Add 1" }).hasAttribute("disabled")).toBe(false)
    )
    expect(getImport).toHaveBeenCalledTimes(2)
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

  it("should close the review when the import is confirmed from another tab", async () => {
    viewer("member")
    const fire = fakeSocket()
    await openImport([
      importItem(0, "party_parrot", "staged"),
      importItem(1, "broken", "failed", "EMOJI_IMAGE_INVALID"),
    ])

    await fire("emoji_import:updated", {
      workspaceId: "ws_1",
      authorId: "usr_me",
      import: IMPORT,
      items: [importItem(0, "party_parrot", "imported")],
    })

    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Import pack" })).toBeNull())
    expect(screen.getByTestId("location").textContent).toBe("?settings=workspace-emoji")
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

  it("should take in only the listed images when all are skipped and a filter adds all", async () => {
    viewer("member")
    fakeSocket()
    const confirm = vi
      .spyOn(customEmojisApi, "confirmImport")
      .mockResolvedValue({ import: IMPORT, items: [], emojis: [], removedEmojiIds: [] })
    const user = userEvent.setup()
    const dialog = await openImport([
      ...Array.from({ length: 12 }, (_, index) => importItem(index, `blob_${index}`, "staged")),
      importItem(12, "cat_jam", "staged"),
      importItem(13, "cat_wave", "staged"),
    ])

    await user.click(within(dialog).getByRole("button", { name: "Skip all" }))
    await user.type(within(dialog).getByRole("searchbox", { name: "Filter images" }), "cat")
    await user.click(within(dialog).getByRole("button", { name: "Add all" }))
    await user.click(within(dialog).getByRole("button", { name: "Add 2" }))

    await waitFor(() => expect(confirm).toHaveBeenCalled())
    expect(confirm.mock.calls[0][2].items).toEqual([
      { emojiId: "custom_emoji_cat_jam", name: "cat_jam" },
      { emojiId: "custom_emoji_cat_wave", name: "cat_wave" },
    ])
  })

  it("should keep a row with a name error listed when the filter does not match it", async () => {
    viewer("member")
    fakeSocket()
    const user = userEvent.setup()
    const dialog = await openImport([
      ...Array.from({ length: 13 }, (_, index) => importItem(index, `blob_${index}`, "staged")),
      { ...importItem(13, "broken", "staged"), name: "Bad Name" },
    ])

    await user.type(within(dialog).getByRole("searchbox", { name: "Filter images" }), "blob_1")
    expect(nameInputs(dialog).map((input) => input.value)).toEqual([
      "blob_1",
      "blob_10",
      "blob_11",
      "blob_12",
      "Bad Name",
    ])
  })

  it("should show the filter only when the review has more than 12 rows", async () => {
    viewer("member")
    fakeSocket()
    const twelve = Array.from({ length: 12 }, (_, index) => importItem(index, `blob_${index}`, "staged"))
    const small = await openImport(twelve)
    const atTwelve = within(small).queryByRole("searchbox", { name: "Filter images" }) !== null
    cleanup()
    const large = await openImport([...twelve, importItem(12, "cat_jam", "staged")])
    expect({
      atTwelve,
      atThirteen: within(large).queryByRole("searchbox", { name: "Filter images" }) !== null,
    }).toEqual({ atTwelve: false, atThirteen: true })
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

  it("should keep the reason on a row whose name was taken when a read from before the confirm lands after it", async () => {
    viewer("member")
    fakeSocket()
    vi.spyOn(customEmojisApi, "confirmImport").mockResolvedValue({
      import: IMPORT,
      items: [importItem(0, "party_parrot", "imported"), importItem(1, "cat_jam", "staged", "EMOJI_NAME_TAKEN")],
      emojis: [],
      removedEmojiIds: [],
    })
    const user = userEvent.setup()
    const before = {
      import: IMPORT,
      items: [importItem(0, "party_parrot", "staged"), importItem(1, "cat_jam", "staged")],
    }
    let answerEarlierRead!: (state: typeof before) => void
    const getImport = vi
      .spyOn(customEmojisApi, "getImport")
      .mockResolvedValueOnce(before)
      .mockImplementationOnce(() => new Promise((resolve) => (answerEarlierRead = resolve)))
    const { queryClient } = renderTab([], `/?settings=workspace-emoji&emoji-import=${IMPORT_ID}`)
    const dialog = await screen.findByRole("dialog", { name: "Import pack" })
    await within(dialog).findAllByRole("textbox", { name: /^Name for / })
    void queryClient.invalidateQueries({ queryKey: customEmojiModule.emojiImportKeys.detail("ws_1", IMPORT_ID) })
    await waitFor(() => expect(getImport).toHaveBeenCalledTimes(2))

    await user.click(within(dialog).getByRole("button", { name: "Add 2" }))
    await waitFor(() => expect(nameInputs(dialog)).toHaveLength(1))
    await act(async () => answerEarlierRead(before))
    await waitFor(() => expect(queryClient.isFetching()).toBe(0))

    const [left] = nameInputs(dialog)
    expect({
      left: left.value,
      reason: document.getElementById(left.getAttribute("aria-describedby") ?? "")?.textContent,
    }).toEqual({ left: "cat_jam", reason: "This name is taken." })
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
  it("should read a pack again from its heading and open the review", async () => {
    viewer("member")
    fakeSocket()
    listEmojis([packed("kitty", "usr_me")])
    const create = vi
      .spyOn(customEmojisApi, "createImport")
      .mockResolvedValue({ ...IMPORT, status: "reading", foundCount: null })
    vi.spyOn(customEmojisApi, "getImport").mockResolvedValue({ import: IMPORT, items: [] })
    const user = userEvent.setup()
    renderTab()

    await user.click(screen.getByRole("button", { name: "Check acme/emoji-pack for updates" }))

    await screen.findByRole("dialog", { name: "Import pack" })
    expect({ created: create.mock.calls, location: screen.getByTestId("location").textContent }).toEqual({
      created: [["ws_1", PACK.url]],
      location: `?settings=workspace-emoji&emoji-import=${IMPORT_ID}`,
    })
  })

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

  it("should leave the link form open, with what was typed, when a check started before it answers", async () => {
    viewer("member")
    fakeSocket()
    listEmojis([packed("kitty", "usr_me")])
    let answer!: (created: EmojiImport) => void
    vi.spyOn(customEmojisApi, "createImport").mockReturnValue(new Promise((resolve) => (answer = resolve)))
    const user = userEvent.setup()
    renderTab()
    const check = screen.getByRole("button", { name: "Check acme/emoji-pack for updates" })

    await user.click(check)
    await user.click(screen.getByRole("link", { name: "Import pack" }))
    const dialog = await screen.findByRole("dialog", { name: "Import pack" })
    await user.type(within(dialog).getByLabelText("Pack link"), "https://github.com/acme/more")
    answer({ ...IMPORT, status: "reading", foundCount: null })
    await waitFor(() => expect(check).toBeEnabled())
    // The router moves in a transition, so a navigation the answer started lands after the button is back.
    await act(async () => {})

    expect({
      location: screen.getByTestId("location").textContent,
      typed: (within(dialog).queryByLabelText("Pack link") as HTMLInputElement | null)?.value,
    }).toEqual({
      location: "?settings=workspace-emoji&emoji-import=new",
      typed: "https://github.com/acme/more",
    })
  })

  it("should leave the upload form alone when a check started before it answers", async () => {
    viewer("member")
    fakeSocket()
    listEmojis([packed("kitty", "usr_me")])
    let answer!: (created: EmojiImport) => void
    vi.spyOn(customEmojisApi, "createImport").mockReturnValue(new Promise((resolve) => (answer = resolve)))
    const user = userEvent.setup()
    renderTab()
    const check = screen.getByRole("button", { name: "Check acme/emoji-pack for updates" })

    await user.click(check)
    await user.click(screen.getByRole("button", { name: "New emoji" }))
    await screen.findByRole("dialog", { name: "New emoji" })
    answer({ ...IMPORT, status: "reading", foundCount: null })
    await waitFor(() => expect(check).toBeEnabled())
    await act(async () => {})

    expect({
      location: screen.getByTestId("location").textContent,
      dialogs: screen.getAllByRole("dialog").map((dialog) => within(dialog).getByRole("heading").textContent),
    }).toEqual({ location: "?settings=workspace-emoji", dialogs: ["New emoji"] })
  })

  it("should let a new file take the name of an emoji the same confirm removes", async () => {
    viewer("member")
    fakeSocket()
    const confirm = vi
      .spyOn(customEmojisApi, "confirmImport")
      .mockResolvedValue({ import: IMPORT, items: [], emojis: [], removedEmojiIds: [] })
    const user = userEvent.setup()
    const { dialog, old } = await openRecheck("usr_me")

    const jam = within(dialog).getByRole("textbox", { name: "Name for emoji/kitty_jam.png" })
    await user.clear(jam)
    await user.type(jam, "kitty_old")
    const takenBefore = within(dialog).queryByText("This name is taken.") !== null
    await user.click(within(dialog).getByRole("checkbox", { name: "Remove :kitty_old:" }))
    const takenAfter = within(dialog).queryByText("This name is taken.") !== null
    await user.click(within(dialog).getByRole("button", { name: "Apply 3 changes" }))

    await waitFor(() => expect(confirm).toHaveBeenCalled())
    expect({ takenBefore, takenAfter, sent: confirm.mock.calls[0][2] }).toEqual({
      takenBefore: true,
      takenAfter: false,
      sent: {
        items: [
          { emojiId: "custom_emoji_kitty_jam", name: "kitty_old" },
          { emojiId: "custom_emoji_kitty_nod", name: "kitty_nod" },
        ],
        remove: [old.id],
      },
    })
  })

  it("should save the new files left out when there is nothing else to confirm", async () => {
    viewer("member")
    fakeSocket()
    const confirm = vi
      .spyOn(customEmojisApi, "confirmImport")
      .mockResolvedValue({ import: IMPORT, items: [], emojis: [], removedEmojiIds: [] })
    const user = userEvent.setup()
    const dialog = await openImport([importItem(0, "party_parrot", "staged")])

    await user.click(within(dialog).getByRole("button", { name: "Remove emoji/party_parrot.png" }))
    await user.click(within(dialog).getByRole("button", { name: "Skip 1" }))

    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Import pack" })).toBeNull())
    expect(confirm.mock.calls).toEqual([["ws_1", IMPORT_ID, { items: [], remove: [] }]])
  })

  it("should say so when nothing in the pack has changed", async () => {
    viewer("member")
    fakeSocket()
    const kitty = packed("kitty", "usr_me")
    listEmojis([kitty])
    vi.spyOn(customEmojisApi, "getImport").mockResolvedValue({
      import: IMPORT,
      items: [{ ...importItem(0, "kitty", "unchanged"), replacesEmojiId: kitty.id! }],
    })
    renderTab([], `/?settings=workspace-emoji&emoji-import=${IMPORT_ID}`)
    const dialog = await screen.findByRole("dialog", { name: "Import pack" })

    expect(await within(dialog).findByText("Nothing has changed in this pack.")).toBeVisible()
    expect(within(dialog).queryByRole("button", { name: /^(Add|Apply)/ })).toBeNull()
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
  it("should show every emoji of a pack when the filter matches its name, and only matching emoji when it matches an emoji name", async () => {
    viewer("member")
    const blobs = Array.from({ length: 12 }, (_, index) => custom(`blob_${index}`, "usr_me"))
    renderPacks([packed("kitty", "usr_me"), packed("nod", "usr_me"), ...blobs])
    const user = userEvent.setup()
    const filter = screen.getByRole("searchbox", { name: "Filter emoji" })
    const rows = () => screen.queryAllByRole("listitem").map((row) => row.querySelector("span.block")?.textContent)

    await user.type(filter, "acme/emoji")
    const byPack = rows()
    await user.clear(filter)
    await user.type(filter, "blob_1")
    const byName = rows()
    await user.clear(filter)
    await user.type(filter, "nothing_here")

    expect({ byPack, byName, none: screen.queryByText("No matches.") !== null, after: rows() }).toEqual({
      byPack: [":kitty:", ":nod:"],
      byName: [":blob_1:", ":blob_10:", ":blob_11:"],
      none: true,
      after: [],
    })
  })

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

  it("should remove nothing when the pack removal is cancelled", async () => {
    viewer("member")
    const emojis = [MINE, packed("kitty", "usr_me")]
    const { queryClient } = renderPacks(emojis)
    const removePack = vi.spyOn(customEmojisApi, "removePack").mockResolvedValue(["emoji_kitty"])
    const user = userEvent.setup()

    const confirm = await askToRemovePack(user)
    await user.click(within(confirm).getByRole("button", { name: "Cancel" }))
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull())

    expect({
      calls: removePack.mock.calls,
      emojis: queryClient.getQueryData<WorkspaceBootstrap>(workspaceKeys.bootstrap("ws_1"))?.emojis,
    }).toEqual({ calls: [], emojis })
  })

  it("should offer pack removal to an admin but not to a member when the member added only some of it", async () => {
    viewer("member")
    renderPacks([packed("kitty", "usr_me"), packed("nod", "usr_other")])
    const member = await packActions(userEvent.setup())
    cleanup()
    renderPacks([packed("kitty", "usr_me"), packed("nod", "usr_other")], ADMIN)
    const admin = await packActions(userEvent.setup())
    expect({ member, admin }).toEqual({ member: ["Open on GitHub"], admin: ["Open on GitHub", "Remove pack"] })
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
