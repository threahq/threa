import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { screen, spyOnExport, userEvent, waitFor, within } from "@/test"
import {
  CUSTOM_EMOJI_MAX_FILE_BYTES,
  WORKSPACE_PERMISSION_SCOPES,
  type EmojiEntry,
  type WorkspaceBootstrap,
} from "@threahq/types"
import { workspaceKeys } from "@/hooks/use-workspaces"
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

function renderTab(permissions: string[] = []) {
  const result = renderWorkspaceSettings(<EmojiTab workspaceId="ws_1" />, {
    permissions: permissions as never,
    route: "/?settings=workspace-emoji",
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
