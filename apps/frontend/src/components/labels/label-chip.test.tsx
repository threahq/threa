import { describe, expect, it } from "vitest"
import { render, screen } from "@testing-library/react"
import { EmojiProvider } from "@/lib/markdown/emoji-context"
import { LabelChip } from "./label-chip"

describe("LabelChip", () => {
  it("should draw the placeholder, not its :name:, when the label's custom emoji was deleted", () => {
    render(
      <EmojiProvider emojis={[]}>
        <LabelChip label={{ color: "#3366ff", emoji: ":gone_parrot:", name: "Launch" }} />
      </EmojiProvider>
    )

    expect({
      placeholder: screen.getByRole("img", { hidden: true, name: ":gone_parrot:" }).tagName,
      literal: screen.queryByText(":gone_parrot:"),
    }).toEqual({ placeholder: "SPAN", literal: null })
  })
})
