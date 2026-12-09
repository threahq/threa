import { describe, expect, it, vi } from "vitest"
import { render, screen } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import * as mentionables from "@/hooks/use-mentionables"
import * as workspaceStore from "@/stores/workspace-store"
import { SearchFilterMenu } from "./search-filter-menu"

const ITEMS = [
  { id: "usr_1", slug: "kim", name: "Kim", type: "user" as const },
  { id: "persona_1", slug: "ariadne", name: "Ariadne", type: "persona" as const },
  { id: "bot_1", slug: "deploybot", name: "Deploy Bot", type: "bot" as const },
  { id: "broadcast_channel", slug: "channel", name: "Channel", type: "broadcast" as const },
]

type Item = { id: string; slug: string; name: string; type: string }

function renderMenu(items: Item[] = ITEMS, workspaceActors: Item[] = items) {
  vi.spyOn(mentionables, "useMentionables").mockReturnValue({
    mentionables: items,
  } as unknown as ReturnType<typeof mentionables.useMentionables>)
  const ofType = (type: string) => workspaceActors.filter((item) => item.type === type) as never
  vi.spyOn(workspaceStore, "useWorkspaceUsers").mockReturnValue(ofType("user"))
  vi.spyOn(workspaceStore, "useWorkspacePersonas").mockReturnValue(ofType("persona"))
  vi.spyOn(workspaceStore, "useWorkspaceBots").mockReturnValue(ofType("bot"))
  const onQueryChange = vi.fn()
  render(<SearchFilterMenu workspaceId="ws_1" query="" onQueryChange={onQueryChange} />)
  return onQueryChange
}

async function openPicker(label: string) {
  await userEvent.click(screen.getByRole("button", { name: "Add search filter" }))
  await userEvent.click(await screen.findByText(label))
}

describe("SearchFilterMenu", () => {
  it("should offer personas and bots in the from picker and commit their slug", async () => {
    const onQueryChange = renderMenu()
    await openPicker("From")

    expect(screen.getByText("Deploy Bot")).toBeInTheDocument()
    expect(screen.queryByText("Channel")).not.toBeInTheDocument()
    await userEvent.click(screen.getByText("Ariadne"))

    expect(onQueryChange).toHaveBeenCalledWith("from:@ariadne ")
  })

  it("should offer personas but not bots in the with picker", async () => {
    const onQueryChange = renderMenu()
    await openPicker("With")

    expect(screen.queryByText("Deploy Bot")).not.toBeInTheDocument()
    await userEvent.click(screen.getByText("Ariadne"))

    expect(onQueryChange).toHaveBeenCalledWith("with:@ariadne ")
  })

  it("should hide a persona or bot whose slug resolves to an earlier actor when picking from", async () => {
    renderMenu([
      { id: "usr_1", slug: "kim", name: "Kim", type: "user" },
      { id: "persona_kim", slug: "kim", name: "Kim Persona", type: "persona" },
      { id: "bot_kim", slug: "kim", name: "Kim Bot", type: "bot" },
      { id: "persona_2", slug: "ops", name: "Ops Persona", type: "persona" },
      { id: "bot_ops", slug: "ops", name: "Ops Bot", type: "bot" },
    ])
    await openPicker("From")

    expect({
      kim: screen.queryByText("Kim") !== null,
      kimPersona: screen.queryByText("Kim Persona") !== null,
      kimBot: screen.queryByText("Kim Bot") !== null,
      opsPersona: screen.queryByText("Ops Persona") !== null,
      opsBot: screen.queryByText("Ops Bot") !== null,
    }).toEqual({ kim: true, kimPersona: false, kimBot: false, opsPersona: true, opsBot: false })
  })

  it("should offer only the first persona when two personas share a slug", async () => {
    renderMenu([
      { id: "persona_a", slug: "ops", name: "Ops One", type: "persona" },
      { id: "persona_b", slug: "ops", name: "Ops Two", type: "persona" },
    ])
    await openPicker("From")

    expect({
      first: screen.queryByText("Ops One") !== null,
      second: screen.queryByText("Ops Two") !== null,
    }).toEqual({ first: true, second: false })
  })

  it("should hide a persona whose slug belongs to a workspace user the with picker does not list", async () => {
    const persona = { id: "persona_kim", slug: "kim", name: "Kim Persona", type: "persona" }
    const hostCopyUser = { id: "usr_host", slug: "kim", name: "Kim Host", type: "user" }
    renderMenu([persona], [hostCopyUser, persona])
    await openPicker("With")

    expect(screen.queryByText("Kim Persona")).not.toBeInTheDocument()
  })

  it("should offer only users when picking a DM partner", async () => {
    renderMenu()
    await openPicker("In DM with")

    expect({
      kim: screen.queryByText("Kim") !== null,
      ariadne: screen.queryByText("Ariadne") !== null,
      bot: screen.queryByText("Deploy Bot") !== null,
    }).toEqual({ kim: true, ariadne: false, bot: false })
  })
})
