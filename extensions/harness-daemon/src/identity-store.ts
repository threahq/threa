import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"
import { isSafeSessionFileName } from "@threahq/harness-client"
import { canonicalOrRaw } from "./discovery"
import { DEFAULT_PROFILE, parseProfileSnapshot, type Profile, UNKNOWN_PROFILE } from "./profiles"

export interface MintedIdentity {
  runtimeSessionId: string
  instanceId: string
  worktree: string
  runtimeKind: string
  mintedAt: string
  source: "mint" | "backfill"
  profileUnreadable?: boolean
  attestedBy?: "ledger" | "inventory" | "launch"
  profile?: Profile
}

export type WriteMintedIdentityResult =
  | { status: "created"; record: MintedIdentity }
  | { status: "exists"; existing: MintedIdentity }
  | { status: "refused"; reason: string }

export function identityStoreDir(): string {
  return process.env.THREA_HARNESSD_IDENTITIES_DIR || join(homedir(), ".threa", "harnessd", "identities")
}

function identityPath(runtimeSessionId: string): string | undefined {
  if (!isSafeSessionFileName(runtimeSessionId)) return undefined
  return join(identityStoreDir(), `${runtimeSessionId}.json`)
}

function parseRecord(text: string): MintedIdentity | undefined {
  const parsed = JSON.parse(text) as Partial<MintedIdentity>
  if (
    typeof parsed.runtimeSessionId !== "string" ||
    !parsed.runtimeSessionId ||
    typeof parsed.instanceId !== "string" ||
    !parsed.instanceId ||
    typeof parsed.worktree !== "string" ||
    !parsed.worktree ||
    (parsed.source !== "mint" && parsed.source !== "backfill")
  ) {
    return undefined
  }
  const profile = parsed.profile === undefined ? undefined : parseProfileSnapshot(parsed.profile)
  const profileUnreadable = parsed.profile !== undefined && !profile
  return {
    runtimeSessionId: parsed.runtimeSessionId,
    instanceId: parsed.instanceId,
    worktree: parsed.worktree,
    runtimeKind: typeof parsed.runtimeKind === "string" ? parsed.runtimeKind : "unknown",
    mintedAt: typeof parsed.mintedAt === "string" ? parsed.mintedAt : "",
    source: parsed.source,
    ...(parsed.attestedBy === "ledger" || parsed.attestedBy === "inventory" || parsed.attestedBy === "launch"
      ? { attestedBy: parsed.attestedBy }
      : {}),
    ...(profile ? { profile } : {}),
    ...(profileUnreadable ? { profileUnreadable: true } : {}),
  }
}

export function matchesRuntimeKind(recordKind: string, kind: string): boolean {
  return recordKind === kind || (kind === "claude-code-channel" && recordKind === "unknown")
}

export function profileForWorktree(
  worktree: string,
  runtimeKind: string,
  records: MintedIdentity[] = readMintedIdentities(),
  canonical: (path: string) => string = canonicalOrRaw
): Profile {
  const found = identityRecordsFor(worktree, records, canonical, runtimeKind)
  if (found.length === 0) return DEFAULT_PROFILE
  if (found.length > 1 || found[0]!.profileUnreadable) return UNKNOWN_PROFILE
  return found[0]!.profile ?? DEFAULT_PROFILE
}

export function recordProfileSnapshot(params: {
  worktree: string
  runtimeSessionId: string
  runtimeKind: string
  profile: Profile
  instanceId?: string
}): void {
  const worktree = canonicalOrRaw(params.worktree)
  for (const record of identityRecordsFor(worktree, undefined, undefined, params.runtimeKind)) {
    clearMintedIdentity(record.runtimeSessionId)
  }
  const written = writeMintedIdentity({
    runtimeSessionId: params.runtimeSessionId,
    instanceId: params.instanceId ?? params.runtimeSessionId,
    worktree: canonicalOrRaw(params.worktree),
    runtimeKind: params.runtimeKind,
    mintedAt: new Date().toISOString(),
    source: "mint",
    profile: params.profile,
  })
  if (written.status !== "created") {
    console.warn(`harnessd: could not record the profile for ${worktree}: ${JSON.stringify(written)}`)
  }
}

export function readMintedIdentities(): MintedIdentity[] {
  const dir = identityStoreDir()
  if (!existsSync(dir)) return []
  let entries: string[]
  try {
    entries = readdirSync(dir).filter((name) => name.endsWith(".json"))
  } catch {
    return []
  }
  const records: MintedIdentity[] = []
  for (const entry of entries) {
    try {
      const record = parseRecord(readFileSync(join(dir, entry), "utf8"))
      if (record) records.push(record)
    } catch {}
  }
  return records
}

export function readMintedIdentity(runtimeSessionId: string): MintedIdentity | undefined {
  const path = identityPath(runtimeSessionId)
  if (!path) return undefined
  try {
    return parseRecord(readFileSync(path, "utf8"))
  } catch {
    return undefined
  }
}

export function identityRecordsFor(
  worktree: string,
  records: MintedIdentity[] = readMintedIdentities(),
  canonical: (path: string) => string = canonicalOrRaw,
  runtimeKind?: string
): MintedIdentity[] {
  const target = canonical(worktree)
  return records.filter(
    (record) =>
      canonical(record.worktree) === target &&
      (runtimeKind === undefined || matchesRuntimeKind(record.runtimeKind, runtimeKind))
  )
}

export function clearMintedIdentity(runtimeSessionId: string): void {
  const path = identityPath(runtimeSessionId)
  if (!path) return
  try {
    rmSync(path, { force: true })
  } catch {}
}

export function forgetMintedIdentitiesFor(worktree: string): string[] {
  const retired: string[] = []
  for (const record of identityRecordsFor(worktree)) {
    const path = identityPath(record.runtimeSessionId)
    if (!path) continue
    try {
      rmSync(path, { force: true })
      retired.push(record.runtimeSessionId)
    } catch {}
  }
  return retired
}

export function writeMintedIdentity(record: MintedIdentity): WriteMintedIdentityResult {
  const path = identityPath(record.runtimeSessionId)
  if (!path)
    return { status: "refused", reason: `unsafe runtime session id: ${JSON.stringify(record.runtimeSessionId)}` }
  const json = `${JSON.stringify(record, null, 2)}\n`
  try {
    mkdirSync(identityStoreDir(), { recursive: true })
    writeFileSync(path, json, { flag: "wx" })
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") {
      return { status: "refused", reason: `could not write ${path}: ${error}` }
    }
    const existing = readMintedIdentity(record.runtimeSessionId)
    return existing
      ? { status: "exists", existing }
      : { status: "refused", reason: `${path} exists but holds no readable identity record` }
  }
  const landed = readMintedIdentity(record.runtimeSessionId)
  if (!landed || landed.runtimeSessionId !== record.runtimeSessionId || landed.instanceId !== record.instanceId) {
    return { status: "refused", reason: `identity record did not read back as written: ${path}` }
  }
  return { status: "created", record: landed }
}
