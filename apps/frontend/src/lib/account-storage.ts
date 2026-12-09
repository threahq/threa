const PREFIX = "threa:acct:"

let owner: string | null = null

export function setStorageAccount(workosUserId: string | null): void {
  owner = workosUserId
}

export function accountStorageKey(suffix: string): string | null {
  return owner ? `${PREFIX}${owner}:${suffix}` : null
}
