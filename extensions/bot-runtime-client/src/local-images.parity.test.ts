import { describe, expect, test } from "bun:test"
import { fileAttachmentLink } from "./local-images"
import {
  parseAttachmentMetadata,
  serializeAttachmentMetadata,
} from "../../../packages/prosemirror/src/attachment-markdown"

describe("fileAttachmentLink parity with @threahq/prosemirror", () => {
  test("should write the title prosemirror serializes and parse it back when a local file link is rewritten", () => {
    const attachment = { id: "attach_1", filename: 'say "hi"\\back.png', mimeType: "image/png", sizeBytes: 12 }

    const link = fileAttachmentLink(attachment, { alt: "" })

    expect({
      target: link.slice(link.indexOf("(attachment:")),
      parsed: parseAttachmentMetadata(link.slice(link.lastIndexOf(' "') + 2, -2)),
    }).toEqual({
      target: `(attachment:attach_1${serializeAttachmentMetadata(attachment)})`,
      parsed: { filename: 'say "hi"\\back.png', mimeType: "image/png", sizeBytes: 12, display: undefined },
    })
  })
})
