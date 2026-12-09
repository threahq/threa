export type DraftRestoreRefusal = "missing" | "host-ineligible" | "raced"

export type DraftRestoreResult = { ok: true } | { ok: false; reason: DraftRestoreRefusal }

export const RESTORE_REFUSAL_MESSAGE: Record<DraftRestoreRefusal, string> = {
  missing: "That draft is no longer there.",
  "host-ineligible": "This stream can't hold that draft — it stays where it is.",
  raced: "That draft moved before it could be restored.",
}
