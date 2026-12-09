import { getAccountAssertionGeneration } from "@/api/account-assertion"

const RETIRE_TIMEOUT_MS = 3000

export interface AccountWorkFence {
  isRetired(): boolean
}

export interface AccountRetirement {
  epoch: number
  generation: number
}

let epoch = 0
const inFlight = new Set<Promise<unknown>>()

export function currentAccountFence(): AccountWorkFence {
  const startedAt = epoch
  const accountGeneration = getAccountAssertionGeneration()
  return {
    isRetired: () => epoch !== startedAt || getAccountAssertionGeneration() !== accountGeneration,
  }
}

export function runAccountOwnedWork<T>(run: (fence: AccountWorkFence) => Promise<T>): Promise<T> {
  const work = Promise.resolve(run(currentAccountFence())).finally(() => {
    inFlight.delete(work)
  })
  inFlight.add(work)
  return work
}

export async function retireAccountWork(timeoutMs: number = RETIRE_TIMEOUT_MS): Promise<AccountRetirement> {
  epoch += 1
  const retirement: AccountRetirement = { epoch, generation: getAccountAssertionGeneration() }
  let timer: ReturnType<typeof setTimeout> | undefined
  await Promise.race([
    Promise.allSettled([...inFlight]),
    new Promise<void>((resolve) => {
      timer = setTimeout(resolve, timeoutMs)
    }),
  ])
  clearTimeout(timer)
  return retirement
}

export function isRetirementCurrent(retirement: AccountRetirement): boolean {
  return retirement.epoch === epoch && retirement.generation === getAccountAssertionGeneration()
}
