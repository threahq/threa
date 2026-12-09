import { ACCOUNT_ASSERTION_HEADER } from "@threahq/types"

let assertedAccountId: string | null = null
let accountGeneration = 0

type MismatchListener = () => void
const mismatchListeners = new Set<MismatchListener>()

export function setAssertedAccount(workosUserId: string | null): void {
  if (assertedAccountId !== workosUserId) accountGeneration += 1
  assertedAccountId = workosUserId
}

export function getAccountAssertionGeneration(): number {
  return accountGeneration
}

export function getAssertedAccount(): string | null {
  return assertedAccountId
}

export function accountAssertionHeaders(): Record<string, string> {
  return assertedAccountId ? { [ACCOUNT_ASSERTION_HEADER]: assertedAccountId } : {}
}

export function reportAccountMismatch(): void {
  for (const listener of mismatchListeners) listener()
}

export function subscribeAccountMismatch(listener: MismatchListener): () => void {
  mismatchListeners.add(listener)
  return () => mismatchListeners.delete(listener)
}
