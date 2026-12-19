import { type Page } from "@playwright/test"
import { sendApiOk } from "./helpers"

const BATCH_SIZE = 5

export async function seedStream(
  page: Page,
  workspaceId: string,
  streamId: string,
  count: number,
  prefix: string
): Promise<string> {
  let lastContent = ""
  let lastSequence = -1
  for (let start = 1; start <= count; start += BATCH_SIZE) {
    const end = Math.min(start + BATCH_SIZE - 1, count)
    const batch: Promise<void>[] = []
    for (let i = start; i <= end; i++) {
      const content = `${prefix} msg-${String(i).padStart(4, "0")}`
      const data = { streamId, content, clientMessageId: crypto.randomUUID() }
      batch.push(
        sendApiOk(
          () => page.request.post(`/api/workspaces/${workspaceId}/messages`, { data }),
          `Seed message ${i}`
        ).then(async (response) => {
          const body = (await response.json()) as { message: { sequence: string } }
          const sequence = Number(body.message.sequence)
          if (sequence > lastSequence) {
            lastSequence = sequence
            lastContent = content
          }
        })
      )
    }
    await Promise.all(batch)
  }
  return lastContent
}
