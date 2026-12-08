import { describe, expect, it, mock } from "bun:test"
import { repairMessageReferences, type ResolvedMessageReference } from "./message-reference-repair"

const MESSAGE = "msg_01JABCDEFGHJKMNPQRSTVWXYZ0"
const OTHER = "msg_01JABCDEFGHJKMNPQRSTVWXYZ1"
const STREAM = "stream_accessible"

function resolver(entries: ResolvedMessageReference[]) {
  return mock(
    async (_workspaceId: string, ids: string[]) =>
      new Map(entries.filter((entry) => ids.includes(entry.messageId)).map((entry) => [entry.messageId, entry]))
  )
}

describe("repairMessageReferences", () => {
  it("repairs bare and message-scheme references in one deduplicated lookup", async () => {
    const resolve = resolver([{ messageId: MESSAGE, streamId: STREAM }])
    const markdown = `${MESSAGE} and [the decision](message:${MESSAGE}) and ${MESSAGE}`

    expect(await repairMessageReferences(markdown, "ws_1", resolve)).toBe(
      `[${MESSAGE}](shared-message:${STREAM}/${MESSAGE}) and [the decision](shared-message:${STREAM}/${MESSAGE}) and [${MESSAGE}](shared-message:${STREAM}/${MESSAGE})`
    )
    expect(resolve).toHaveBeenCalledTimes(1)
    expect(resolve.mock.calls[0]).toEqual(["ws_1", [MESSAGE]])
  })

  it("validates supplied streams and leaves missing references literal", async () => {
    const resolve = resolver([{ messageId: MESSAGE, streamId: STREAM }])
    const markdown = `[wrong](message:stream_other/${MESSAGE}) [missing](message:${OTHER})`
    expect(await repairMessageReferences(markdown, "ws_1", resolve)).toBe(markdown)
  })

  it("preserves code, URLs, existing links, substrings, marks, and reruns", async () => {
    const resolve = resolver([{ messageId: MESSAGE, streamId: STREAM }])
    const markdown = `**${MESSAGE}** \`${MESSAGE}\` \`\`${MESSAGE}\`\` [kept](https://example.com/${MESSAGE}) [escaped\\] label ${MESSAGE}](https://example.com) x${MESSAGE}\n\n\`\`\`txt\n${MESSAGE}\n\`\`\``
    const repaired = await repairMessageReferences(markdown, "ws_1", resolve)
    expect(repaired).toBe(
      `**[${MESSAGE}](shared-message:${STREAM}/${MESSAGE})** \`${MESSAGE}\` \`\`${MESSAGE}\`\` [kept](https://example.com/${MESSAGE}) [escaped\\] label ${MESSAGE}](https://example.com) x${MESSAGE}\n\n\`\`\`txt\n${MESSAGE}\n\`\`\``
    )
    expect(await repairMessageReferences(repaired, "ws_1", resolve)).toBe(repaired)
  })

  it("skips tilde, indented, nested, and longer fenced code", async () => {
    const resolve = resolver([{ messageId: MESSAGE, streamId: STREAM }])
    const markdown = [
      "~~~ts",
      MESSAGE,
      "~~~",
      `    ${MESSAGE}`,
      "> - ````md",
      `>   [code](message:${MESSAGE}) ${MESSAGE}`,
      ">   ````",
      MESSAGE,
    ].join("\n")

    expect(await repairMessageReferences(markdown, "ws_1", resolve)).toBe(
      markdown.slice(0, markdown.lastIndexOf(MESSAGE)) + `[${MESSAGE}](shared-message:${STREAM}/${MESSAGE})`
    )
  })

  it("repairs the reported message id only in prose", async () => {
    const reproduced = "msg_01M1S8X2TV8W001X8Q6Z3BMNGV"
    const resolve = resolver([{ messageId: reproduced, streamId: STREAM }])
    const markdown = `See ${reproduced}\n\n~~~ts\n${reproduced}\n~~~\n\nhttps://example.com?q=${reproduced}`
    expect(await repairMessageReferences(markdown, "ws_1", resolve)).toBe(
      `See [${reproduced}](shared-message:${STREAM}/${reproduced})\n\n~~~ts\n${reproduced}\n~~~\n\nhttps://example.com?q=${reproduced}`
    )
  })
})
