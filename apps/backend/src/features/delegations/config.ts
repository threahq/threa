/**
 * How long a claim holds without a heartbeat before the expiry sweep reopens
 * the delegation. Local agents heartbeat well inside this (the 5.3 endpoints
 * renew on every progress report); 15 minutes tolerates a laptop napping
 * through a poll cycle without letting a dead claim wedge the task for long.
 */
export const DELEGATION_CLAIM_TTL_SECONDS = 15 * 60

/** Expiry-sweep cadence. Lapsed claims reopen within a minute of the TTL passing. */
export const DELEGATION_EXPIRY_SWEEP_INTERVAL_MS = 60_000
