import { z } from "zod"
import { AgentStepTypes } from "@threahq/types"
import { base64ToBytes, bytesToBase64, decryptAttachmentBytes, type AttachmentRef } from "@threahq/crypto"
import { defineAgentTool, type AgentTool, type AgentToolResult } from "@threahq/agent-runtime/runtime"

export interface EnclaveAttachmentStore {
  refsById: Map<string, AttachmentRef>
  ciphertextById: Map<string, string>
}

const ReadAttachmentSchema = z.object({
  attachmentId: z.string().describe("The attachment id from an [Attached: …] note in the conversation"),
})

export function createEnclaveReadAttachmentTool(store: EnclaveAttachmentStore): AgentTool {
  return defineAgentTool({
    name: "read_attachment",
    description: `Read a file attached to this conversation. Use the attachment id from the [Attached: "filename" (attachment id)] note on the message that shared it.

Works for any attached file: images and PDFs are loaded for direct viewing; text files (markdown, code, CSV, logs) return their contents.`,
    categories: [],
    promptBlock: `## Reading Attachments

You have a \`read_attachment\` tool to read a file shared in this conversation.

When to use read_attachment:
- When the user asks you to look at or analyze an attached file
- When a message carries an \`[Attached: "filename" (attachment id)]\` note and you need the file's actual content

Images and PDFs are returned for direct viewing; text-readable files return their contents.`,
    inputSchema: ReadAttachmentSchema,

    execute: async (input): Promise<AgentToolResult> => {
      const ref = store.refsById.get(input.attachmentId)
      const ciphertext = store.ciphertextById.get(input.attachmentId)
      if (!ref || !ciphertext) {
        return {
          output: JSON.stringify({
            error: "Attachment not available in this conversation (unknown id, or the file was too large to ship)",
            attachmentId: input.attachmentId,
          }),
        }
      }

      let bytes: Uint8Array
      try {
        bytes = await decryptAttachmentBytes({ ciphertext: base64ToBytes(ciphertext), key: ref.key, iv: ref.iv })
      } catch {
        return {
          output: JSON.stringify({ error: "Attachment could not be decrypted", attachmentId: input.attachmentId }),
        }
      }

      if (ref.mimeType.startsWith("image/")) {
        return {
          output: `Image loaded: ${ref.filename} (${ref.mimeType})`,
          multimodal: [{ type: "image", url: `data:${ref.mimeType};base64,${bytesToBase64(bytes)}` }],
        }
      }
      if (ref.mimeType === "application/pdf") {
        return {
          output: `File loaded: ${ref.filename} (${ref.mimeType})`,
          multimodal: [{ type: "file", data: bytesToBase64(bytes), mediaType: ref.mimeType, filename: ref.filename }],
        }
      }

      const text = decodeUtf8(bytes)
      if (text !== null) {
        return { output: `Contents of "${ref.filename}":\n\n${text}` }
      }
      return {
        output: JSON.stringify({
          error: `Attachment is a binary format (${ref.mimeType}) that can't be read directly`,
          attachmentId: input.attachmentId,
        }),
      }
    },

    trace: {
      stepType: AgentStepTypes.TOOL_CALL,
      formatContent: (input, result) => {
        if (result.multimodal && result.multimodal.length > 0) {
          return `Loaded attachment: ${(input as { attachmentId: string }).attachmentId}`
        }
        return result.output
      },
    },
  })
}

export function decodeUtf8(bytes: Uint8Array): string | null {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes)
  } catch {
    return null
  }
}
