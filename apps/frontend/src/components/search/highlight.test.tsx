import { render } from "@testing-library/react"
import { describe, expect, it } from "vitest"
import { extractSearchTerms, HighlightedText } from "./highlight"

function marked(text: string, query: string): (string | null)[] {
  const { container } = render(<HighlightedText text={text} terms={extractSearchTerms(query)} />)
  return Array.from(container.querySelectorAll("mark"), (mark) => mark.textContent)
}

describe("HighlightedText", () => {
  it("highlights a possessive or punctuated word as the bare word", () => {
    expect(marked("Pierre built a game and a Game.", "Pierre's game,")).toEqual(["Pierre", "game", "Game"])
  })

  it("highlights a bare word only where it stands alone", () => {
    expect(marked("an item in the shelter", "it's she's")).toEqual([])
    expect(marked("she said it", "she's it's")).toEqual(["she", "it"])
  })

  it("highlights from the start of a word, and anywhere in unspaced scripts", () => {
    expect(marked("nothing beats a thing that games well", "thing game")).toEqual(["thing", "game"])
    expect(marked("我们的游戏很好", "游戏")).toEqual(["游戏"])
  })

  it("keeps the term as typed for filters", () => {
    expect(extractSearchTerms("C++ Pierre's")).toEqual(["C++", "Pierre's"])
    expect(marked("learning C++ today", "C++")).toEqual(["C++"])
  })
})
