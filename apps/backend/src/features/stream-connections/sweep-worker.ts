import type { JobHandler } from "@threahq/backend-common"
import type { StreamConnectionSweepJobData } from "../../lib/queue"
import type { StreamConnectionImportService } from "./import"

/** The longest a change, or a user's new name or avatar, waits when its poke is lost. */
export const STREAM_CONNECTION_SWEEP_INTERVAL_SECONDS = 300

export function createStreamConnectionSweepWorker(deps: {
  streamConnectionImportService: StreamConnectionImportService
}): JobHandler<StreamConnectionSweepJobData> {
  return async () => {
    await deps.streamConnectionImportService.enqueueAllPulls()
    await deps.streamConnectionImportService.enqueueAllProfileRefreshes()
  }
}
