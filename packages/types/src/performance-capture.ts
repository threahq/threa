import { z } from "zod"

export const PERF_MARK_NAMES = [
  "bootstrap.fetch",
  "bootstrap.preRead",
  "bootstrap.tx",
  "bootstrap.cleanup",
  "bootstrap.seed",
  "bootstrap.publish",
  "bootstrap.rowsWritten",
  "bootstrap.rowsSkipped",
  "bootstrap.diff",
  "bootstrap.storePublish",
  "bootstrap.cachePublish",
  "bootstrap.wsJoin",
  "bootstrap.workspaceRead",
  "bootstrap.streamJoins",
  "catchup.entryApply",
  "catchup.replay",
  "catchup.collapse",
  "catchup.serialReplay",
  "catchup.abandoned",
  "stream.subscriptions",
  "stream.catchupSettle",
  "stream.cursorRead",
  "stream.roomJoin",
  "store.tableSubscriptions",
  "actors.lookupBuild",
  "stream.eventApply",
  "stream.idbTransaction",
  "stream.eventTx",
  "stream.appendStarted",
  "stream.appendTx",
  "stream.patchStarted",
  "stream.eventPatch",
  "stream.contextRows",
  "stream.activityApply",
  "stream.liveCommitFold",
  "stream.liveWriteBatch",
  "stream.eventDuplicate",
  "liveQuery.rerun",
  "liveQuery.load",
  "draft.staging",
  "draft.stagedChars",
  "editor.externalSync",
  "timeline.windowItems",
  "timeline.derive",
  "timeline.tailLoad",
  "timeline.rangeReadStarted",
  "timeline.rangeRead",
  "timeline.rangeRows",
  "timeline.unsentReadStarted",
  "timeline.unsentRead",
  "timeline.unsentRows",
  "idb.readTx",
  "idb.readTxWait",
  "idb.writeTx",
  "idb.writeTxCommit",
  "idb.txStores",
  "sqlite.open",
  "sqlite.mirrorApply",
  "sqlite.mirrorFailure",
  "sqlite.backfillStore",
  "sqlite.backfillDone",
  "sqlite.readMs",
  "idb.readMsShadow",
  "sqlite.readMismatch",
  "sqlite.readSkipped",
  "sqlite.readFallback",
  "sqlite.readWriteDeferred",
  "sqlite.upgrade",
  "sqlite.drainFailure",
  "sqlite.foreignWrite",
  "sqlite.decisionOverdue",
  "sqlite.import",
  "prefetch.inboxLate",
  "probe.idbRead",
  "probe.fileRead",
  "probe.fileReadsDuringIdbStall",
  "probe.slowestFileReadDuringIdbStall",
  "observer.longTask",
  "observer.eventDuration",
  "observer.frameGap",
] as const

export type PerfMarkName = (typeof PERF_MARK_NAMES)[number]

export const PERF_DEVICE_CLASSES = ["low", "mid", "high"] as const

export type PerfDeviceClass = (typeof PERF_DEVICE_CLASSES)[number]

export const PERF_CAPTURE_MAX_SAMPLES = 2048

export const performanceSampleSchema = z
  .object({
    name: z.enum(PERF_MARK_NAMES),
    at: z.number(),
    value: z.number().optional(),
    count: z.number().optional(),
  })
  .strict()

export type PerformanceSample = z.infer<typeof performanceSampleSchema>

export const performanceCaptureSchema = z
  .object({
    captureId: z
      .string()
      .min(1)
      .max(64)
      .regex(/^cap_[0-9A-Za-z]+$/),
    appVersion: z
      .string()
      .min(1)
      .max(64)
      .regex(/^[0-9A-Za-z._-]+$/),
    deviceClass: z.enum(PERF_DEVICE_CLASSES),
    startedAt: z.string().datetime(),
    samples: z.array(performanceSampleSchema).max(PERF_CAPTURE_MAX_SAMPLES),
  })
  .strict()

export type PerformanceCapture = z.infer<typeof performanceCaptureSchema>
