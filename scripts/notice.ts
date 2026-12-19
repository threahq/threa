import { parseArgs } from "node:util"
import {
  applyServiceNoticeUpdate,
  DEFAULT_SERVICE_NOTICE,
  isStrongETag,
  parseServiceNotice,
  parseServiceNoticeUpdate,
  SERVICE_NOTICE_MAX_LENGTH,
  SERVICE_NOTICE_OPS_PATH,
  SERVICE_NOTICE_ORIGIN,
  SERVICE_NOTICE_PUBLIC_PATH,
  SERVICE_NOTICE_VERSION_HEADER,
} from "../apps/frontend/service-notice/contract"
import { HOSTED_REGIONS, isHostedRegion } from "../apps/frontend/src/lib/regions"

const help = {
  usage: [
    "bun run notice status",
    'bun run notice publish [--message "text"] [--region <id>] [--apply --if-match <version>]',
    "bun run notice clear [--region <id>] [--apply --if-match <version>]",
  ],
  regions: HOSTED_REGIONS,
  preview: "Publish and clear preview by default. Publish without --message previews the default outage message.",
  apply:
    "Use the version from status or preview. Writes require NOTICE_ACCESS_CLIENT_ID and NOTICE_ACCESS_CLIENT_SECRET.",
}

interface NoticeOptions {
  fetch?: (url: string, init: RequestInit) => Promise<Response>
  env?: Readonly<Record<string, string | undefined>>
}

interface NoticeResult {
  exitCode: number
  output: object
}

type NoticeError =
  | "invalid_arguments"
  | "unavailable"
  | "missing_credentials"
  | "access_denied"
  | "conflict"
  | "unverified"

function failure(code: NoticeError, error: string): NoticeResult {
  return { exitCode: 1, output: { code, error } }
}

function parseFlags(args: readonly string[]) {
  return parseArgs({
    args: [...args],
    allowPositionals: true,
    tokens: true,
    options: {
      apply: { type: "boolean" },
      "if-match": { type: "string" },
      message: { type: "string" },
      region: { type: "string" },
    },
  })
}

async function readSnapshot(response: Response) {
  const etag = response.headers.get(SERVICE_NOTICE_VERSION_HEADER)
  if (response.status !== 200 || !isStrongETag(etag)) throw new Error("Missing notice state")
  const notice = parseServiceNotice(await response.json())
  if (!notice) throw new Error("Invalid notice state")
  return { ...notice, version: etag.slice(1, -1) }
}

function parseCommand(args: readonly string[]) {
  let parsed: ReturnType<typeof parseFlags>
  try {
    parsed = parseFlags(args)
  } catch {
    return failure("invalid_arguments", "Invalid arguments. Run bun run notice --help.")
  }

  const { positionals, values, tokens } = parsed
  const [command] = positionals
  const flags = tokens.filter((token) => token.kind === "option").map((token) => token.name)
  if (
    positionals.length !== 1 ||
    !["status", "publish", "clear"].includes(command) ||
    new Set(flags).size !== flags.length ||
    (command === "status" && flags.length > 0) ||
    (command !== "publish" && values.message !== undefined)
  ) {
    return failure("invalid_arguments", "Invalid arguments. Run bun run notice --help.")
  }

  if (command === "status") return { kind: "status" } as const
  const etag = `"${values["if-match"] ?? ""}"`
  if (values.apply ? !isStrongETag(etag) : values["if-match"] !== undefined) {
    return failure(
      "invalid_arguments",
      "--apply and --if-match <version> must be used together. Supply the unquoted version from status or preview."
    )
  }

  if (values.region !== undefined && !isHostedRegion(values.region)) {
    return failure("invalid_arguments", `Use --region with one of ${HOSTED_REGIONS.join(", ")}.`)
  }
  const proposed = parseServiceNoticeUpdate({
    ...(values.region === undefined ? {} : { region: values.region }),
    message: command === "publish" ? (values.message ?? DEFAULT_SERVICE_NOTICE) : null,
  })
  if (!proposed)
    return failure(
      "invalid_arguments",
      `Use a nonempty single-line message of at most ${SERVICE_NOTICE_MAX_LENGTH} characters.`
    )

  return values.apply ? ({ kind: "apply", proposed, etag } as const) : ({ kind: "preview", proposed } as const)
}

export async function runNotice(args: readonly string[], options: NoticeOptions = {}): Promise<NoticeResult> {
  if (args.length === 1 && (args[0] === "--help" || args[0] === "-h")) return { exitCode: 0, output: help }
  const command = parseCommand(args)
  if ("exitCode" in command) return command

  const fetchNotice = options.fetch ?? fetch
  const request = (path: string, init?: RequestInit) =>
    fetchNotice(`${SERVICE_NOTICE_ORIGIN}${path}`, {
      ...init,
      redirect: "error",
      signal: AbortSignal.timeout(10_000),
    })
  const readPublic = async () => readSnapshot(await request(SERVICE_NOTICE_PUBLIC_PATH))

  if (command.kind !== "apply") {
    try {
      const current = await readPublic()
      if (command.kind === "status") {
        const masking = current.message && current.regions ? { regionalNoticesMasked: true } : {}
        return { exitCode: 0, output: { ...current, ...masking } }
      }

      const { message, region } = command.proposed
      const next = applyServiceNoticeUpdate(current, command.proposed)
      const masking =
        current.regions || next.regions
          ? {
              regionalNoticesMasked: Boolean(current.message && current.regions),
              proposedRegionalNoticesMasked: Boolean(next.message && next.regions),
            }
          : {}
      const scope = region ? { proposedRegion: region } : {}
      return { exitCode: 0, output: { ...current, ...masking, ...scope, proposedMessage: message, dryRun: true } }
    } catch {
      return failure(
        "unavailable",
        "Could not read the public service notice. Run bun run notice status to check again."
      )
    }
  }

  const env = options.env ?? process.env
  const clientId = env.NOTICE_ACCESS_CLIENT_ID
  const clientSecret = env.NOTICE_ACCESS_CLIENT_SECRET
  if (!clientId?.trim() || !clientSecret?.trim()) {
    return failure(
      "missing_credentials",
      "Set NOTICE_ACCESS_CLIENT_ID and NOTICE_ACCESS_CLIENT_SECRET before applying a change."
    )
  }

  const { proposed, etag } = command
  const unverified = failure(
    "unverified",
    "The write outcome could not be verified. Run bun run notice status before making another change."
  )
  try {
    const response = await request(SERVICE_NOTICE_OPS_PATH, {
      method: "PUT",
      body: JSON.stringify(proposed),
      headers: {
        "Content-Type": "application/json",
        "If-Match": etag,
        "CF-Access-Client-Id": clientId,
        "CF-Access-Client-Secret": clientSecret,
      },
    })
    if (response.status === 412)
      return failure("conflict", "The service notice changed. Run bun run notice status before trying again.")
    if (response.status === 401 || response.status === 403)
      return failure("access_denied", "Cloudflare Access rejected the write credentials.")

    const written = await readSnapshot(response)
    const current = await readPublic()
    const writtenMessage = proposed.region ? (written.regions?.[proposed.region] ?? null) : written.message
    if (
      writtenMessage === proposed.message &&
      written.version !== etag.slice(1, -1) &&
      current.message === written.message &&
      HOSTED_REGIONS.every((region) => current.regions?.[region] === written.regions?.[region]) &&
      current.version === written.version
    ) {
      return { exitCode: 0, output: current }
    }
    return unverified
  } catch {
    return unverified
  }
}

if (import.meta.main) {
  const result = await runNotice(Bun.argv.slice(2))
  console.log(JSON.stringify(result.output))
  process.exitCode = result.exitCode
}
