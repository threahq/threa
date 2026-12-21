import {
  BotIcon,
  Eye,
  FileText,
  ChannelIcon,
  Lightbulb,
  MessageSquare,
  Paperclip,
  Plug,
  ScrollText,
  Search,
  Send,
  ShieldCheck,
  Tag,
  UserCog,
  Users,
  Zap,
  type LucideIcon,
} from "@/components/icons"
import {
  BOT_API_KEY_ELIGIBLE_SCOPES,
  WORKSPACE_PERMISSION_SCOPES as S,
  apiKeyEligibleScopes,
  type ApiKeyKind,
  type WorkspacePermissionSlug,
} from "@threahq/types"

export type ScopeLevel = "none" | "read" | "write"
export type AreaLevel = ScopeLevel | "partial"

export interface ScopeArea {
  id: string
  label: string
  icon: LucideIcon
  read: readonly WorkspacePermissionSlug[]
  write: readonly WorkspacePermissionSlug[]
}

export interface ScopeAreaGroup {
  id: string
  label: string
  areas: readonly ScopeArea[]
}

export const API_KEY_SCOPE_GROUPS: readonly ScopeAreaGroup[] = [
  {
    id: "conversations",
    label: "Conversations",
    areas: [
      { id: "messages", label: "Messages", icon: MessageSquare, read: [S.MESSAGES_READ], write: [S.MESSAGES_WRITE] },
      { id: "search", label: "Search", icon: Search, read: [S.MESSAGES_SEARCH], write: [] },
      { id: "streams", label: "Streams", icon: ChannelIcon, read: [S.STREAMS_READ], write: [S.STREAMS_WRITE] },
      { id: "docs", label: "Docs", icon: FileText, read: [S.DOCS_READ], write: [S.DOCS_WRITE] },
      {
        id: "attachments",
        label: "Attachments",
        icon: Paperclip,
        read: [S.ATTACHMENTS_READ],
        write: [S.ATTACHMENTS_WRITE],
      },
    ],
  },
  {
    id: "workspace",
    label: "Workspace",
    areas: [
      { id: "people", label: "People", icon: Users, read: [S.USERS_READ], write: [] },
      { id: "memory", label: "Memory", icon: Lightbulb, read: [S.MEMOS_READ], write: [] },
      { id: "labels", label: "Labels", icon: Tag, read: [S.LABELS_READ], write: [S.LABELS_WRITE] },
    ],
  },
  {
    id: "agents",
    label: "Agents",
    areas: [
      {
        id: "delegations",
        label: "Delegations",
        icon: Send,
        read: [S.DELEGATIONS_READ],
        write: [S.DELEGATIONS_WRITE],
      },
      {
        id: "presence",
        label: "Bot presence",
        icon: BotIcon,
        read: [S.BOT_RUNTIME_READ],
        write: [S.BOT_RUNTIME_WRITE],
      },
      {
        id: "invocations",
        label: "Invocations",
        icon: Zap,
        read: [S.BOT_INVOCATIONS_READ],
        write: [S.BOT_INVOCATIONS_WRITE],
      },
      { id: "audit", label: "Audit log", icon: ScrollText, read: [S.AUDIT_READ], write: [] },
      { id: "personal-bots", label: "Personal bots", icon: UserCog, read: [], write: [S.BOTS_CREATE_PERSONAL] },
    ],
  },
]

const ALL_AREAS = API_KEY_SCOPE_GROUPS.flatMap((group) => group.areas)

const ELIGIBLE_BY_KIND: Record<ApiKeyKind, ReadonlySet<string>> = {
  user: new Set(apiKeyEligibleScopes("user")),
  bot: new Set(apiKeyEligibleScopes("bot")),
}

function areaSlugs(area: ScopeArea): readonly WorkspacePermissionSlug[] {
  return [...area.read, ...area.write]
}

function scopeGroupsFor(kind: ApiKeyKind): readonly ScopeAreaGroup[] {
  const eligible = ELIGIBLE_BY_KIND[kind]
  return API_KEY_SCOPE_GROUPS.map((group) => ({
    ...group,
    areas: group.areas.filter((area) => areaSlugs(area).every((slug) => eligible.has(slug))),
  }))
}

export const API_KEY_SCOPE_GROUPS_BY_KIND: Record<ApiKeyKind, readonly ScopeAreaGroup[]> = {
  user: scopeGroupsFor("user"),
  bot: scopeGroupsFor("bot"),
}

export const CONNECTED_BOT_SCOPES: readonly WorkspacePermissionSlug[] = [
  S.BOT_RUNTIME_READ,
  S.BOT_RUNTIME_WRITE,
  S.BOT_INVOCATIONS_READ,
  S.BOT_INVOCATIONS_WRITE,
  S.MESSAGES_READ,
  S.MESSAGES_WRITE,
  S.STREAMS_READ,
  S.ATTACHMENTS_READ,
  S.ATTACHMENTS_WRITE,
]

interface ScopePreset {
  id: string
  label: string
  icon: LucideIcon
  scopes: readonly WorkspacePermissionSlug[]
}

export const API_KEY_SCOPE_PRESETS: readonly ScopePreset[] = [
  { id: "read-only", label: "Read only", icon: Eye, scopes: ALL_AREAS.flatMap((area) => area.read) },
  { id: "connected-bot", label: "Connected bot", icon: Plug, scopes: CONNECTED_BOT_SCOPES },
  { id: "full", label: "Full access", icon: ShieldCheck, scopes: BOT_API_KEY_ELIGIBLE_SCOPES },
]

const AREA_SCOPES: ReadonlySet<string> = new Set(ALL_AREAS.flatMap(areaSlugs))

export function isAreaScope(scope: string): boolean {
  return AREA_SCOPES.has(scope)
}

function countIn(set: ReadonlySet<string>, scopes: Iterable<string>): number {
  let count = 0
  for (const scope of scopes) if (set.has(scope)) count++
  return count
}

export function eligibleCount(kind: ApiKeyKind, scopes: Iterable<string>): number {
  return countIn(ELIGIBLE_BY_KIND[kind], scopes)
}

export function areaLevel(area: ScopeArea, scopes: ReadonlySet<string>): AreaLevel {
  const held = (slug: string) => scopes.has(slug)
  const readHeld = area.read.filter(held).length
  const writeHeld = area.write.filter(held).length
  if (readHeld === 0 && writeHeld === 0) return "none"
  if (readHeld < area.read.length) return "partial"
  if (writeHeld === 0) return "read"
  return writeHeld === area.write.length ? "write" : "partial"
}

function clampLevel(area: ScopeArea, level: ScopeLevel): ScopeLevel {
  if (level === "write" && area.write.length === 0) return "read"
  if (level === "read" && area.read.length === 0) return "none"
  return level
}

export function withAreaLevel<T extends string>(scopes: ReadonlySet<T>, area: ScopeArea, level: ScopeLevel): Set<T> {
  const next = new Set<string>(scopes)
  for (const slug of [...area.read, ...area.write]) next.delete(slug)
  const target = clampLevel(area, level)
  if (target !== "none") for (const slug of area.read) next.add(slug)
  if (target === "write") for (const slug of area.write) next.add(slug)
  return next as Set<T>
}

export function withGroupLevel<T extends string>(scopes: ReadonlySet<T>, group: ScopeAreaGroup, level: ScopeLevel) {
  return group.areas.reduce((next, area) => withAreaLevel(next, area, level), new Set(scopes))
}

export function groupLevel(group: ScopeAreaGroup, scopes: ReadonlySet<string>): ScopeLevel | null {
  const levels: ScopeLevel[] = ["none", "read", "write"]
  return (
    levels.find((level) => group.areas.every((area) => areaLevel(area, scopes) === clampLevel(area, level))) ?? null
  )
}

export function matchingPreset(scopes: ReadonlySet<string>): ScopePreset | null {
  const count = countIn(AREA_SCOPES, scopes)
  return API_KEY_SCOPE_PRESETS.find((p) => p.scopes.length === count && p.scopes.every((s) => scopes.has(s))) ?? null
}

export function grantedAreas(scopes: ReadonlySet<string>): { area: ScopeArea; level: Exclude<AreaLevel, "none"> }[] {
  return ALL_AREAS.flatMap((area) => {
    const level = areaLevel(area, scopes)
    return level === "none" ? [] : [{ area, level }]
  })
}
