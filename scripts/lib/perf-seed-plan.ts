export const PERF_SEED_FIXED_PROFILES = [
  "large-stream",
  "thread-100",
  "thread-500",
  "thread-2000",
  "drafts",
  "board-large",
  "workspace-wide",
] as const

export type PerfSeedFixedProfile = (typeof PERF_SEED_FIXED_PROFILES)[number]

export const PERF_SEED_PARAMETERISED_PROFILE = "missed-entries"

export const SYNC_LOG_ENTRIES_PER_MESSAGE = 3

export const DRAFT_PROFILE_SIZES = [1_024, 10_240, 102_400, 262_144] as const

export const BOARD_LARGE_MESSAGES_PER_STREAM = 3

export const BOARD_LARGE_STREAM_COUNT = 24

export const WORKSPACE_WIDE_STREAM_COUNT = 60

export const WORKSPACE_WIDE_MESSAGES_PER_STREAM = 1

export interface ParsedProfile {
  readonly name: PerfSeedFixedProfile | typeof PERF_SEED_PARAMETERISED_PROFILE
  readonly entries?: number
}

export interface PlannedStreamSlot {
  readonly key: string
  readonly kind: "channel" | "thread"
  readonly parentKey?: string
  readonly messageTarget: number
}

export interface PlannedDraft {
  readonly key: string
  readonly chars: number
}

export interface PerfSeedSpec {
  readonly profile: string
  readonly slots: readonly PlannedStreamSlot[]
  readonly drafts: readonly PlannedDraft[]
}

export interface ExistingState {
  readonly messageCounts: Readonly<Record<string, number | undefined>>
  readonly draftKeys?: readonly string[]
}

export type SeedOperation =
  | {
      readonly kind: "createStream"
      readonly key: string
      readonly streamKind: "channel" | "thread"
      readonly parentKey?: string
    }
  | { readonly kind: "postMessages"; readonly key: string; readonly from: number; readonly count: number }
  | {
      readonly kind: "advanceSyncLog"
      readonly key: string
      readonly entries: number
      readonly runMarker: string
    }
  | { readonly kind: "upsertDraft"; readonly key: string; readonly chars: number }

export class UnknownPerfProfileError extends Error {
  constructor(raw: string) {
    super(
      `Unknown perf-seed profile "${raw}". Known: ${[...PERF_SEED_FIXED_PROFILES, `${PERF_SEED_PARAMETERISED_PROFILE}=<N>`].join(", ")}`
    )
    this.name = "UnknownPerfProfileError"
  }
}

export function parseProfile(raw: string): ParsedProfile {
  const trimmed = raw.trim()
  if ((PERF_SEED_FIXED_PROFILES as readonly string[]).includes(trimmed)) {
    return { name: trimmed as PerfSeedFixedProfile }
  }

  const match = /^missed-entries=(\d+)$/.exec(trimmed)
  if (match) {
    const entries = Number(match[1])
    if (entries <= 0 || entries > 100_000) throw new UnknownPerfProfileError(raw)
    return { name: PERF_SEED_PARAMETERISED_PROFILE, entries }
  }

  throw new UnknownPerfProfileError(raw)
}

export function messagesForMissedEntries(entries: number): number {
  return Math.max(1, Math.ceil(entries / SYNC_LOG_ENTRIES_PER_MESSAGE))
}

function threadSpec(profile: PerfSeedFixedProfile, replies: number): PerfSeedSpec {
  const channelKey = `perf-${profile}`
  return {
    profile,
    slots: [
      { key: channelKey, kind: "channel", messageTarget: 1 },
      { key: `${channelKey}-thread`, kind: "thread", parentKey: channelKey, messageTarget: replies },
    ],
    drafts: [],
  }
}

export function seedSpec(profile: ParsedProfile): PerfSeedSpec {
  switch (profile.name) {
    case "large-stream":
      return {
        profile: "large-stream",
        slots: [{ key: "perf-large-stream", kind: "channel", messageTarget: 5_000 }],
        drafts: [],
      }
    case "thread-100":
      return threadSpec("thread-100", 100)
    case "thread-500":
      return threadSpec("thread-500", 500)
    case "thread-2000":
      return threadSpec("thread-2000", 2_000)
    case "missed-entries": {
      const entries = profile.entries
      if (entries === undefined) throw new UnknownPerfProfileError("missed-entries")
      return {
        profile: `missed-entries=${entries}`,
        slots: [{ key: "perf-missed-entries", kind: "channel", messageTarget: 0 }],
        drafts: [],
      }
    }
    case "drafts":
      return {
        profile: "drafts",
        slots: DRAFT_PROFILE_SIZES.map((chars) => ({
          key: `perf-draft-${chars}`,
          kind: "channel" as const,
          messageTarget: 0,
        })),
        drafts: DRAFT_PROFILE_SIZES.map((chars) => ({ key: `perf-draft-${chars}`, chars })),
      }
    case "board-large":
      return {
        profile: "board-large",
        slots: Array.from({ length: BOARD_LARGE_STREAM_COUNT }, (_, i) => ({
          key: `perf-board-${String(i + 1).padStart(2, "0")}`,
          kind: "channel" as const,
          messageTarget: BOARD_LARGE_MESSAGES_PER_STREAM,
        })),
        drafts: [],
      }
    case "workspace-wide":
      return {
        profile: "workspace-wide",
        slots: Array.from({ length: WORKSPACE_WIDE_STREAM_COUNT }, (_, i) => ({
          key: `perf-wide-${String(i + 1).padStart(2, "0")}`,
          kind: "channel" as const,
          messageTarget: WORKSPACE_WIDE_MESSAGES_PER_STREAM,
        })),
        drafts: [],
      }
  }
}

export function planSeed(profile: ParsedProfile, existing: ExistingState, runMarker?: string): SeedOperation[] {
  const spec = seedSpec(profile)
  const operations: SeedOperation[] = []

  for (const slot of spec.slots) {
    const have = existing.messageCounts[slot.key]
    if (have === undefined) {
      operations.push({
        kind: "createStream",
        key: slot.key,
        streamKind: slot.kind,
        ...(slot.parentKey ? { parentKey: slot.parentKey } : {}),
      })
    }
    const seeded = have ?? 0
    if (seeded < slot.messageTarget) {
      operations.push({ kind: "postMessages", key: slot.key, from: seeded + 1, count: slot.messageTarget - seeded })
    }
  }

  if (profile.name === PERF_SEED_PARAMETERISED_PROFILE) {
    const entries = profile.entries
    if (entries === undefined) throw new UnknownPerfProfileError("missed-entries")
    if (!runMarker) throw new Error("planSeed needs a runMarker for missed-entries — each run must open a fresh gap.")
    operations.push({ kind: "advanceSyncLog", key: spec.slots[0]!.key, entries, runMarker })
  }

  const draftKeys = new Set(existing.draftKeys ?? [])
  for (const draft of spec.drafts) {
    if (!draftKeys.has(draft.key)) operations.push({ kind: "upsertDraft", key: draft.key, chars: draft.chars })
  }

  return operations
}

export function messageContent(key: string, ordinal: number): string {
  return `${key} #${String(ordinal).padStart(5, "0")}`
}
