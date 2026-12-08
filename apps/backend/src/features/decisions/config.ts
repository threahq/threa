/** Decision-request timing. One source of truth (INV-33). */

/**
 * Expiry-sweep cadence. A decision carries its own `expiresAt`, so the sweep
 * only has to notice one passing — 30 s keeps the card's "expired" state close
 * enough to the deadline that a waiting runtime is not left guessing.
 */
export const DECISION_EXPIRY_SWEEP_INTERVAL_MS = 30_000

export { DECISION_NOTE_MAX_CHARS, DECISION_OPTION_ID_MAX_CHARS } from "@threahq/types"
