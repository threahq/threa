import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { render, waitFor } from "@testing-library/react"
import { stubImageLoading } from "@/test"
import { MentionList } from "./mention-list"
import type { Mentionable } from "./types"

describe("MentionList persona rows", () => {
  beforeEach(() => {
    stubImageLoading()
  })
  afterEach(() => vi.unstubAllGlobals())

  it("renders a custom persona's avatar image (not just the emoji fallback)", async () => {
    const items: Mentionable[] = [
      {
        id: "persona_1",
        slug: "stefan",
        name: "Stefan",
        type: "persona",
        avatarEmoji: "🐹",
        avatarUrl: "/api/workspaces/ws_1/personas/persona_1/avatar/123.64.webp",
      },
    ]

    const { container } = render(<MentionList items={items} clientRect={() => new DOMRect()} command={() => {}} />)

    await waitFor(() => {
      const img = container.querySelector("img")
      expect(img).toHaveAttribute("src", "/api/workspaces/ws_1/personas/persona_1/avatar/123.64.webp")
    })
  })

  it("falls back to the emoji when the persona has no image", () => {
    const items: Mentionable[] = [
      { id: "persona_2", slug: "ariadne-fork", name: "Fork", type: "persona", avatarEmoji: "🧵" },
    ]

    const { container, getByRole } = render(
      <MentionList items={items} clientRect={() => new DOMRect()} command={() => {}} />
    )

    expect(getByRole("img", { name: "🧵" })).toBeInTheDocument()
    expect(container.querySelector("img")).not.toBeInTheDocument()
  })

  it("tags a personal persona row with 'Personal' and leaves shared rows untagged (user-scoped-personas)", () => {
    const items: Mentionable[] = [
      { id: "persona_personal", slug: "coach", name: "My Coach", type: "persona", avatarEmoji: "🧠", isPersonal: true },
      { id: "persona_shared", slug: "coach", name: "Team Coach", type: "persona", avatarEmoji: "📣" },
    ]

    const { getByText, queryAllByText } = render(
      <MentionList items={items} clientRect={() => new DOMRect()} command={() => {}} />
    )

    // Both @coach rows render; only the owner's personal one carries the tag.
    expect(getByText("My Coach")).toBeInTheDocument()
    expect(getByText("Team Coach")).toBeInTheDocument()
    expect(queryAllByText("Personal")).toHaveLength(1)
  })
})

describe("MentionList mention-only bots", () => {
  it("badges another user's personal bot as mention-only with the owner hint", () => {
    const items: Mentionable[] = [
      { id: "bot_theirs", slug: "kris-bot", name: "Kris's Bot", type: "bot", mentionOnly: true },
    ]

    const { getByText } = render(<MentionList items={items} clientRect={() => new DOMRect()} command={() => {}} />)

    expect(getByText("Mention only")).toBeInTheDocument()
    expect(getByText(/only its owner can invoke it/)).toBeInTheDocument()
  })

  it("keeps the plain Bot badge for invocable bots", () => {
    const items: Mentionable[] = [{ id: "bot_own", slug: "my-bot", name: "My Bot", type: "bot" }]

    const { getByText, queryByText } = render(
      <MentionList items={items} clientRect={() => new DOMRect()} command={() => {}} />
    )

    expect(getByText("Bot")).toBeInTheDocument()
    expect(queryByText("Mention only")).not.toBeInTheDocument()
  })
})
