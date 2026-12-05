import { afterEach, describe, expect, it, mock, spyOn } from "bun:test"
import { ATTACHMENT_PROCESSING_MAX_BYTES, ProcessingStatuses } from "@threahq/types"
import type { OutboxEvent } from "../../lib/outbox"
import { JobQueues } from "../../lib/queue"
import { AttachmentRepository } from "./repository"
import { AttachmentUploadedHandler } from "./uploaded-outbox-handler"

const OVERSIZED = ATTACHMENT_PROCESSING_MAX_BYTES + 1

function uploadedEvent(attachmentId: string, filename: string, mimeType: string, sizeBytes: number): OutboxEvent {
  return {
    id: 1n,
    eventType: "attachment:uploaded",
    payload: {
      workspaceId: "ws_1",
      attachmentId,
      filename,
      mimeType,
      sizeBytes,
      storagePath: `ws_1/${attachmentId}/${filename}`,
    },
    createdAt: new Date(),
  } as unknown as OutboxEvent
}

describe("AttachmentUploadedHandler", () => {
  afterEach(() => {
    mock.restore()
  })

  it("should skip buffer-reading processors above the extraction ceiling and still dispatch media and small files", async () => {
    const updateStatus = spyOn(AttachmentRepository, "updateProcessingStatus").mockResolvedValue(true)
    const send = mock(async () => "job_1")
    const handler = new AttachmentUploadedHandler({} as any, { send } as any, { debounceMs: 0, maxWaitMs: 0 })
    const processEvent = (event: OutboxEvent) =>
      (handler as unknown as { processEvent(e: OutboxEvent): Promise<void> }).processEvent(event)

    await processEvent(uploadedEvent("attach_pdf_big", "big.pdf", "application/pdf", OVERSIZED))
    await processEvent(uploadedEvent("attach_txt_big", "big.txt", "text/plain", OVERSIZED))
    await processEvent(uploadedEvent("attach_img_big", "big.png", "image/png", OVERSIZED))
    await processEvent(uploadedEvent("attach_img_named_video", "picture.mp4", "image/png", OVERSIZED))
    await processEvent(uploadedEvent("attach_vid_big", "big.mp4", "video/mp4", OVERSIZED))
    await processEvent(uploadedEvent("attach_aud_big", "big.mp3", "audio/mpeg", OVERSIZED))
    await processEvent(uploadedEvent("attach_pdf_ok", "ok.pdf", "application/pdf", ATTACHMENT_PROCESSING_MAX_BYTES))

    expect({
      skipped: updateStatus.mock.calls.map((call) => call.slice(1)),
      jobs: send.mock.calls.map((call) => {
        const [queue, data] = call as unknown as [string, { attachmentId: string }]
        return [queue, data.attachmentId]
      }),
    }).toEqual({
      skipped: [
        ["ws_1", "attach_pdf_big", ProcessingStatuses.SKIPPED],
        ["ws_1", "attach_txt_big", ProcessingStatuses.SKIPPED],
        ["ws_1", "attach_img_big", ProcessingStatuses.SKIPPED],
        ["ws_1", "attach_img_named_video", ProcessingStatuses.SKIPPED],
      ],
      jobs: [
        [JobQueues.VIDEO_TRANSCODE_SUBMIT, "attach_vid_big"],
        [JobQueues.AUDIO_PROCESS, "attach_aud_big"],
        [JobQueues.PDF_PREPARE, "attach_pdf_ok"],
      ],
    })
  })
})
