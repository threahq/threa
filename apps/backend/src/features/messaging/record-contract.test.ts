import { describe, expect, test } from "bun:test"
import type { RecordMessage, RecordOutboxPayloadMap } from "@threahq/record"
import type { OutboxEventPayloadMap } from "../../lib/outbox"
import type { MessageCreatedPayload, MessageEditedPayload } from "./event-service"
import type { Message } from "./repository"

type WithEventBody<P extends { event: object }, Body> = Omit<P, "event"> & {
  event: Omit<P["event"], "payload"> & { payload: Body }
}

describe("record message contract", () => {
  test("a Threa message is a record message, checked by the typechecker", () => {
    const message = {} as Message
    const contract: RecordMessage = message
    expect(contract).toBe(message)
  })

  test("Threa's message outbox payloads, with the event bodies Threa writes, are record payloads, checked by the typechecker", () => {
    const threa = {
      "message:created": {} as WithEventBody<OutboxEventPayloadMap["message:created"], MessageCreatedPayload>,
      "message:edited": {} as WithEventBody<OutboxEventPayloadMap["message:edited"], MessageEditedPayload>,
      "message:deleted": {} as OutboxEventPayloadMap["message:deleted"],
    }
    const contract: RecordOutboxPayloadMap = threa
    expect(contract).toBe(threa)
  })
})
