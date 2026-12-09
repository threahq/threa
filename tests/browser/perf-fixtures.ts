import { type Page } from "@playwright/test"
import { sendApiOk } from "./helpers"

const BATCH_SIZE = 5

export async function seedStream(
  page: Page,
  workspaceId: string,
  streamId: string,
  count: number,
  prefix: string
): Promise<void> {
  for (let start = 1; start <= count; start += BATCH_SIZE) {
    const end = Math.min(start + BATCH_SIZE - 1, count)
    const batch: Promise<void>[] = []
    for (let i = start; i <= end; i++) {
      const data = {
        streamId,
        content: `${prefix} msg-${String(i).padStart(4, "0")}`,
        clientMessageId: crypto.randomUUID(),
      }
      batch.push(
        sendApiOk(() => page.request.post(`/api/workspaces/${workspaceId}/messages`, { data }), `Seed message ${i}`)
      )
    }
    await Promise.all(batch)
  }
}
