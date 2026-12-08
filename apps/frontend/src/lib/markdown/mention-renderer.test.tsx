import { describe, it, expect } from "vitest"
import { render, screen } from "@testing-library/react"
import { MemoryRouter } from "react-router-dom"
import { StreamTypes } from "@threahq/types"
import { renderMentions, processChildrenForMentions } from "./mention-renderer"
import { ChannelLinkProvider } from "./channel-link-context"
import { commandChipStyle, commandFlagChipStyle, commandValueStyle } from "./chip-styles"

// No-op emoji lookup for mention tests (not testing emoji rendering here)
const noEmoji = () => null

describe("mention-renderer", () => {
  describe("renderMentions", () => {
    it("should return plain text when no mentions or channels", () => {
      const result = renderMentions("Hello world", noEmoji)

      expect(result).toHaveLength(1)
      expect(result[0]).toBe("Hello world")
    })

    it("should parse single @mention", () => {
      const result = renderMentions("Hey @kristoffer!", noEmoji)

      expect(result).toHaveLength(3)
      expect(result[0]).toBe("Hey ")
      expect(result[2]).toBe("!")
    })

    it("should parse single #channel", () => {
      const result = renderMentions("Check #general", noEmoji)

      expect(result).toHaveLength(2)
      expect(result[0]).toBe("Check ")
    })

    it("should parse mixed mentions and channels", () => {
      const result = renderMentions("@kristoffer in #engineering", noEmoji)

      expect(result).toHaveLength(3)
      expect(result[1]).toBe(" in ")
    })

    it("should render broadcast mentions with orange styling", () => {
      const result = renderMentions("@channel", noEmoji)
      render(<>{result}</>)

      const chip = screen.getByText(/@channel/)
      expect(chip).toBeInTheDocument()
      expect(chip.className).toContain("bg-orange")
    })

    it("should not parse email addresses as mentions", () => {
      const result = renderMentions("Contact test@example.com", noEmoji)

      // Email addresses should NOT extract mentions (@ preceded by alphanumeric)
      expect(result).toHaveLength(1)
      expect(result[0]).toBe("Contact test@example.com")
    })
  })

  describe("processChildrenForMentions", () => {
    it("should process array children", () => {
      const children = ["Hey ", "@kristoffer", " check this"]
      const result = processChildrenForMentions(children, noEmoji)
      render(<div data-testid="container">{result}</div>)

      expect(screen.getByText(/@kristoffer/)).toBeInTheDocument()
    })
  })

  describe("channel link rendering", () => {
    const streams = [
      { id: "stream_abc", type: StreamTypes.CHANNEL, slug: "general" },
      { id: "stream_def", type: StreamTypes.CHANNEL, slug: "engineering" },
      { id: "stream_ghi", type: StreamTypes.SCRATCHPAD, slug: null },
    ]

    function renderWithChannelLinks(text: string) {
      const result = renderMentions(text, noEmoji)
      return render(
        <MemoryRouter>
          <ChannelLinkProvider workspaceId="workspace_123" streams={streams}>
            <>{result}</>
          </ChannelLinkProvider>
        </MemoryRouter>
      )
    }

    it("should render known channel as a link", () => {
      renderWithChannelLinks("Check #general")

      const link = screen.getByRole("link", { name: /#general/ })
      expect(link).toBeInTheDocument()
      expect(link).toHaveAttribute("href", "/w/workspace_123/s/stream_abc")
    })

    it("should leave an unknown channel as plain text", () => {
      renderWithChannelLinks("Check #nonexistent")

      expect(screen.queryByText("#nonexistent")).not.toBeInTheDocument()
      expect(screen.queryByRole("link")).not.toBeInTheDocument()
      expect(screen.getByText("Check #nonexistent")).toBeInTheDocument()
    })

    it("should not link non-channel stream types", () => {
      renderWithChannelLinks("#general")

      const links = screen.getAllByRole("link")
      expect(links).toHaveLength(1)
    })
  })

  describe("edge cases", () => {
    it("leaves a token glued to other text as plain text", () => {
      const glued = ["@alice@bob", "@alice#general", "@threahq/bots", "#general/sub", "`@alice`", "@alice's"]

      expect(glued.map((text) => renderMentions(text, noEmoji))).toEqual(glued.map((text) => [text]))
    })

    it("should stop at punctuation", () => {
      const result = renderMentions("@kristoffer, please check", noEmoji)

      expect(result).toHaveLength(2)
      expect(result[1]).toBe(", please check")
    })
  })

  describe("slash command rendering", () => {
    const isKnown = (name: string) => name === "invite" || name === "help"
    const isKnown2 = (name: string) => name === "spawn"
    const spawnArgs = (name: string) =>
      name === "spawn"
        ? {
            flags: new Map([
              ["model", new Set(["opus", "sonnet"])],
              ["thinking", new Set(["low", "high"])],
            ]),
            values: new Set(["claude", "pi"]),
          }
        : { flags: new Map<string, Set<string>>(), values: new Set<string>() }

    it("renders a known command as a styled chip", () => {
      const result = renderMentions("/invite @alice", noEmoji, isKnown)
      render(<>{result}</>)

      expect(screen.getByText("/invite")).toBeInTheDocument()
    })

    it("leaves an unknown command as plain text", () => {
      const result = renderMentions("/s", noEmoji, isKnown)

      expect(result).toEqual(["/s"])
    })

    it("does not treat a slash in the middle of a line as a command", () => {
      const result = renderMentions("see /help for more", noEmoji, isKnown)

      expect(result).toEqual(["see /help for more"])
    })

    it("chips a declared argument and its value as one block in two colors", () => {
      render(<>{renderMentions("/spawn claude /model opus /thinking high", noEmoji, isKnown2, spawnArgs)}</>)

      const blocks = [
        ["/spawn", "claude", commandChipStyle],
        ["/model", "opus", commandFlagChipStyle],
        ["/thinking", "high", commandFlagChipStyle],
      ] as const
      for (const [name, value, chipStyle] of blocks) {
        const valueSpan = screen.getByText(value)
        expect(valueSpan.className).toContain(commandValueStyle)
        const chip = valueSpan.parentElement
        expect(chip?.textContent).toBe(`${name} ${value}`)
        expect(chip?.className).toContain(chipStyle)
      }
    })

    it("leaves the command's free text as prose", () => {
      const result = renderMentions("/spawn claude fix the archive gap", noEmoji, isKnown2, spawnArgs)

      expect(result[result.length - 1]).toBe(" fix the archive gap")
    })
  })
})
