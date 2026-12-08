import { describe, expect, it } from "bun:test"
import { parseReactDirectives } from "./react-directives"

describe("parseReactDirectives", () => {
  it("strips directives and returns them in order", () => {
    expect(
      parseReactDirectives(
        [
          "Done.",
          "THREA_REACT: msg_1 :tada:",
          "  THREA_REACT: msg_1 👍",
          "THREA_UNREACT: msg_2 :eyes:",
          "THREA_UNREACT: msg_2 :x:",
        ].join("\n")
      )
    ).toEqual({
      text: "Done.",
      reactions: [
        { emoji: ":tada:", messageId: "msg_1" },
        { emoji: "👍", messageId: "msg_1" },
        { emoji: ":eyes:", messageId: "msg_2", remove: true },
        { emoji: ":x:", messageId: "msg_2", remove: true },
      ],
    })
  })

  it("leaves directives inside code fences alone", () => {
    const text = "```\nTHREA_REACT: :ok:\n```\n~~~\nTHREA_REACT: :ok:\n~~~"
    expect(parseReactDirectives(text)).toEqual({ text, reactions: [] })
  })

  it("keeps a line that names no message id and single emoji as text", () => {
    const text = "THREA_REACT: is how you react\nTHREA_REACT: msg_1\nTHREA_UNREACT: msg_1 :x: :y:\nTHREA_REACT: :tada:"
    expect(parseReactDirectives(text)).toEqual({ text, reactions: [] })
  })

  it("closes a fence only on the same character, at least as long, without an info string", () => {
    const text = [
      "````md",
      "```",
      "THREA_REACT: :a:",
      "```js",
      "~~~~",
      "THREA_REACT: :b:",
      "````",
      "THREA_REACT: msg_1 :c:",
    ].join("\n")
    expect(parseReactDirectives(text)).toEqual({
      text: ["````md", "```", "THREA_REACT: :a:", "```js", "~~~~", "THREA_REACT: :b:", "````"].join("\n"),
      reactions: [{ emoji: ":c:", messageId: "msg_1" }],
    })
  })
})
