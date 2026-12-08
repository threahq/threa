import { type Page } from "@playwright/test"
import { sendApiOk } from "./helpers"

/**
 * Fixture helpers for performance reproduction specs. Helpers only — no new
 * Playwright project, no timing assertions. Seeding mirrors
 * `infinite-scroll.spec.ts`: batched API posts, batch size 5.
 *
 * The equivalent out-of-band harness is `scripts/perf-seed.ts`; the profiles it
 * exposes and the marks each one proves are in `docs/perf/reproduction-matrix.md`.
 */

const BATCH_SIZE = 5

/** Post `count` messages carrying `prefix` into a stream, in bounded parallel batches. */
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
      // A seed write is idempotent by its own client id: Wrangler's restart 503
      // can arrive after the row committed, and a retry must return that row
      // instead of inserting a second one.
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
