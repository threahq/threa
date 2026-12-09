import type { CommandClaim } from "@threahq/harness-client"
import { failureExcerpt, postThrea, type ThreaTarget } from "./threa-http"

export interface CommandReporter {
  progress(step: string): Promise<void>
  complete(): Promise<void>
  fail(message: string): Promise<void>
  stop(): void
}

export const CLAIM_RENEW_EVERY_MS = 30_000
export const CLAIM_TTL_SECONDS = 120

export function claimCommandReporter(
  target: ThreaTarget,
  claim: CommandClaim,
  command: string,
  post: typeof postThrea = postThrea
): CommandReporter {
  const base = `/bot-invocations/${claim.invocationId}`
  const fenced = { instanceId: claim.instanceId, claimToken: claim.claimToken }
  const report = async (path: string, body: Record<string, unknown>, what: string): Promise<boolean> => {
    try {
      const response = await post(target, `${base}${path}`, { ...fenced, ...body })
      if (response.ok) return true
      console.error(`harnessd: could not ${what}: ${await failureExcerpt(response)}`)
    } catch (error) {
      console.error(`harnessd: could not ${what}: ${error instanceof Error ? error.message : String(error)}`)
    }
    return false
  }
  const renew = () => void report("/renew", { claimTtlSeconds: CLAIM_TTL_SECONDS }, `renew the /${command} claim`)
  renew()
  const timer = setInterval(renew, CLAIM_RENEW_EVERY_MS)
  timer.unref()
  return {
    progress: async (step) => void (await report("/progress", { step }, `report "${step}"`)),
    complete: async () => {
      if (!(await report("/complete", { noResponse: true }, `close the /${command} command`))) {
        throw new Error(`harnessd: /${command} finished but its command could not be closed`)
      }
    },
    fail: async (message) =>
      void (await report("/fail", { errorMessage: message.slice(0, 1000) }, `fail the /${command} command`)),
    stop: () => clearInterval(timer),
  }
}

export interface ClaimReporterDeps {
  readClaim: (path: string) => CommandClaim
  commandReporter: (claim: CommandClaim) => CommandReporter
}

export async function parseOrFailClaim<T>(
  args: string[],
  parse: (args: string[]) => T,
  deps: () => ClaimReporterDeps
): Promise<T> {
  try {
    return parse(args)
  } catch (error) {
    const index = args.indexOf("--claim-file")
    const path = index === -1 ? undefined : args[index + 1]
    if (path && !path.startsWith("--")) {
      try {
        const { readClaim, commandReporter } = deps()
        const reporter = commandReporter(readClaim(path))
        try {
          await reporter.fail(error instanceof Error ? error.message : String(error))
        } finally {
          reporter.stop()
        }
      } catch (failure) {
        console.error(`harnessd: could not fail the command: ${failure instanceof Error ? failure.message : failure}`)
      }
    }
    throw error
  }
}

export function consoleCommandReporter(command: string): CommandReporter {
  return {
    progress: async (step) => console.log(`${command}\t${step}`),
    complete: async () => undefined,
    fail: async () => undefined,
    stop: () => undefined,
  }
}
