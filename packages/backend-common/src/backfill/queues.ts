/** Every host registers the plan and chunk workers under these names: migrations enqueue `backfill.plan` by name (INV-67). */
export const BackfillQueues = {
  PLAN: "backfill.plan",
  CHUNK: "backfill.chunk",
} as const
