import { describe, expect, it, mock } from "bun:test"
import type { Pool } from "pg"
import { createMessageHandlers } from "./handlers"

function setup({ e2eEnabled, message }: { e2eEnabled: boolean; message: Record<string, unknown> }) {
  const createMessageForPrincipalReturningConversation = mock(async (_principal: unknown, _params: unknown) => ({
    message,
  }))
  const handlers = createMessageHandlers({
    pool: {} as Pool,
    eventService: { createMessageForPrincipalReturningConversation } as never,
    streamService: {
      resolveMessageWriteTarget: mock(async () => ({ kind: "local", stream: { id: "stream_1", e2eEnabled } })),
    } as never,
    enqueuedMessageService: {} as never,
    streamConnectionForwardService: null,
  })
  const response = {
    statusCode: 200,
    body: undefined as unknown,
    status(code: number) {
      this.statusCode = code
      return this
    },
    json(payload: unknown) {
      this.body = payload
      return this
    },
  }
  const send = (content: Record<string, unknown>) =>
    handlers.create(
      { user: { id: "usr_1" }, workspaceId: "ws_1", body: { streamId: "stream_1", ...content } } as never,
      response as never
    )
  return { createMessageForPrincipalReturningConversation, response, send }
}

describe("createMessageHandlers.create", () => {
  it("should return ciphertext as a base64 string when a sealed message is created", async () => {
    const { response, send } = setup({
      e2eEnabled: true,
      message: { id: "msg_1", streamId: "stream_1", ciphertext: Buffer.from("ciphertext") },
    })

    await send({
      ciphertext: Buffer.from("ciphertext").toString("base64"),
      envelope: { v: 2, keyGeneration: 0, iv: "aXY=", aad: "msg_1" },
      e2eVersion: 2,
    })

    expect({ status: response.statusCode, body: response.body }).toEqual({
      status: 201,
      body: {
        message: { id: "msg_1", streamId: "stream_1", ciphertext: Buffer.from("ciphertext").toString("base64") },
      },
    })
  })

  it("should gate inline attachment references alongside fresh uploads when a markdown message is sent", async () => {
    const { createMessageForPrincipalReturningConversation, send } = setup({
      e2eEnabled: false,
      message: { id: "msg_1", streamId: "stream_1", ciphertext: null },
    })

    await send({ content: "see [plan.png](attachment:attach_inline)", attachmentIds: ["attach_fresh"] })

    const params = createMessageForPrincipalReturningConversation.mock.calls[0]![1] as { attachmentIds?: string[] }
    expect(params.attachmentIds?.toSorted()).toEqual(["attach_fresh", "attach_inline"])
  })
})
