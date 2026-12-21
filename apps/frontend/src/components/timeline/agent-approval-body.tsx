import { useEffect, useState, type CSSProperties, type ReactNode } from "react"
import {
  Archive,
  ArrowDown,
  ArrowRight,
  ArrowUp,
  BotIcon,
  CalendarClock,
  Check,
  FolderGit2,
  Github,
  ChannelIcon,
  Hourglass,
  KeyRound,
  LogOut,
  MessageSquare,
  Minus,
  Plus,
  RotateCcw,
  Shield,
  Unplug,
  type LucideIcon,
} from "@/components/icons"
import {
  AGENT_APPROVAL_NAMES_MAX,
  WORKSPACE_INTEGRATION_PROVIDER_NAMES,
  type AgentApprovalCard,
  type AgentApprovalSubject,
  type NamedSample,
  type WorkspaceIntegrationProvider,
  type WorkspacePermissionSlug,
  type WorkspaceRoleSlug,
} from "@threahq/types"
import { WorkspaceIcon } from "@/components/workspace-icon"
import { useWorkspaceFromStore, useWorkspaceStreams } from "@/stores/workspace-store"
import { APPROVAL_NEW_KEY_LABEL, roleLabel, scopeLabel, type ApprovalEffect } from "@/lib/agent-approvals"
import { formatShortMonthDay } from "@/lib/dates"
import { getInitials } from "@/lib/initials"
import { streamChipParts, streamLabel } from "@/lib/streams"
import { cn } from "@/lib/utils"
import { avatarShape } from "@/components/ui/avatar"

const STRONG_MUTED = "text-[hsl(var(--muted-foreground-strong))]"
const KEPT_SCOPES_SHOWN = 5
const DAY_MS = 24 * 60 * 60 * 1000

const BADGE_CLASS: Record<ApprovalEffect, string> = {
  gain: "bg-primary text-primary-foreground",
  lose: "bg-destructive text-white",
  neutral: "bg-muted-foreground text-white",
}

const FACT_CLASS: Record<"gain" | "lose" | "keep", { row: string; icon: string }> = {
  gain: { row: "text-foreground/90", icon: "bg-primary/[0.14] text-accent-foreground" },
  lose: { row: "text-foreground/90", icon: "bg-destructive/10 text-destructive" },
  keep: { row: STRONG_MUTED, icon: cn("bg-muted", STRONG_MUTED) },
}

function plural(count: number, one: string, many: string): string {
  return `${count.toLocaleString()} ${count === 1 ? one : many}`
}

function isAdminRole(role: WorkspaceRoleSlug): boolean {
  return role === "admin" || role === "owner"
}

interface AgentApprovalBodyProps {
  approval: AgentApprovalCard
  effect: ApprovalEffect
  workspaceId: string
  open: boolean
  expiresAt?: string
}

export function AgentApprovalBody({ approval, effect, workspaceId, open, expiresAt }: AgentApprovalBodyProps) {
  return (
    <div className="px-4 pb-3.5 pt-3">
      <div className="flex min-w-0 items-center gap-1.5 text-[12px] text-muted-foreground">
        <KeyRound className="size-[13px] shrink-0" aria-hidden="true" />
        <span className="shrink-0 font-medium text-foreground/80">Your agent</span>
        <span className={cn("min-w-0 truncate font-mono text-[11.5px]", STRONG_MUTED)}>
          {approval.requesterKeyName}
        </span>
        {open && expiresAt && <ApprovalCountdown expiresAt={expiresAt} />}
      </div>
      <SubjectPlate subject={approval.subject} effect={effect} workspaceId={workspaceId} open={open} />
      {open && <SubjectFacts subject={approval.subject} workspaceId={workspaceId} />}
    </div>
  )
}

function ApprovalCountdown({ expiresAt }: { expiresAt: string }) {
  const deadline = Date.parse(expiresAt)
  const [now, setNow] = useState(() => Date.now())
  const remainingMs = Math.max(0, deadline - now)
  const done = Number.isNaN(deadline) || remainingMs === 0
  useEffect(() => {
    if (done) return
    const id = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(id)
  }, [done])
  if (Number.isNaN(deadline)) return null
  const urgent = remainingMs < 60_000
  const value = urgent ? `${Math.ceil(remainingMs / 1000)}s` : `${Math.ceil(remainingMs / 60_000)}m`
  return (
    <span
      aria-label={`Expires in ${value}`}
      className={cn(
        "ml-auto inline-flex shrink-0 items-center gap-1 rounded-inline py-0.5 pl-1.5 pr-2 text-[12px] tabular-nums",
        urgent ? "bg-destructive/10 text-destructive" : "bg-accent text-accent-foreground"
      )}
    >
      <Hourglass className="size-[11px]" aria-hidden="true" />
      {value}
    </span>
  )
}

function SubjectPlate({
  subject,
  effect,
  workspaceId,
  open,
}: {
  subject: AgentApprovalSubject
  effect: ApprovalEffect
  workspaceId: string
  open: boolean
}) {
  const workspace = <WorkspaceChip workspaceId={workspaceId} />
  let tile: ReactNode
  let tileClass = "bg-muted text-foreground"
  let tileShape: CSSProperties | undefined
  let badge: LucideIcon
  let name: ReactNode
  let sub: ReactNode
  let mono = false
  switch (subject.kind) {
    case "removeMember":
      tile = getInitials(subject.member.name)
      tileShape = avatarShape("person")
      badge = Minus
      name = subject.member.name
      sub = <>Remove from {workspace}</>
      break
    case "inviteMembers":
      tile = <span className="tabular-nums">{subject.emails.length}</span>
      badge = Plus
      name = plural(subject.emails.length, "person", "people")
      sub = (
        <>
          Invite to {workspace} as <RoleChip role={subject.role} />
        </>
      )
      break
    case "changeMemberRole":
      tile = getInitials(subject.member.name)
      tileShape = avatarShape("person")
      badge = effect === "gain" ? ArrowUp : ArrowDown
      name = subject.member.name
      sub = (
        <>
          <RoleChip role={subject.fromRole} was />
          <ArrowRight className="size-[13px] text-muted-foreground" aria-label="to" />
          <RoleChip role={subject.toRole} /> in {workspace}
        </>
      )
      break
    case "archiveBot":
      tile = <BotIcon className="size-5" aria-hidden="true" />
      tileShape = avatarShape("agent")
      tileClass = "bg-emerald-500/10 text-emerald-600 dark:bg-emerald-500/[0.14] dark:text-emerald-400"
      badge = Archive
      name = subject.bot.name
      sub = <>Archive in {workspace}</>
      break
    case "grantKeyAdminScopes":
      tile = <KeyRound className="size-5" aria-hidden="true" />
      tileClass = "bg-accent text-accent-foreground"
      badge = Shield
      name = subject.key.name
      mono = true
      sub = <>Admin scopes in {workspace}</>
      break
    case "disconnectIntegration":
      tile = <ProviderGlyph provider={subject.provider} />
      tileClass = subject.provider === "github" ? "bg-foreground text-card" : "bg-[#5e6ad2] text-white"
      badge = Unplug
      name = subject.accountName ?? WORKSPACE_INTEGRATION_PROVIDER_NAMES[subject.provider]
      sub = <>Disconnect from {workspace}</>
      break
  }
  const Badge = badge
  const isNewKey = subject.kind === "grantKeyAdminScopes" && subject.key.id === null
  return (
    <div className="mt-3 flex items-center gap-3">
      <div
        className={cn(
          "relative grid size-10 shrink-0 place-items-center rounded-control text-[15px] font-medium tracking-[-0.01em]",
          tileClass,
          !open && "opacity-85"
        )}
        style={tileShape}
      >
        {tile}
        <span
          aria-hidden="true"
          className={cn(
            "absolute -bottom-[5px] -right-[5px] grid size-[18px] place-items-center rounded-full shadow-[0_0_0_2px_hsl(var(--card))]",
            BADGE_CLASS[effect]
          )}
        >
          <Badge className="size-[11px]" strokeWidth={2.75} />
        </span>
      </div>
      <div className="min-w-0 flex-1">
        <div className="flex min-w-0 items-center gap-1.5">
          <p
            className={cn(
              "min-w-0 truncate leading-[1.3]",
              mono ? "font-mono text-[14px] font-medium" : "text-[15px] font-semibold tracking-[-0.01em]",
              open ? "text-foreground" : "text-foreground/80"
            )}
          >
            {name}
          </p>
          {isNewKey && <Chip className="shrink-0">{APPROVAL_NEW_KEY_LABEL}</Chip>}
        </div>
        <div className={cn("mt-0.5 flex flex-wrap items-center gap-x-[5px] gap-y-1 text-[13px]", STRONG_MUTED)}>
          {sub}
        </div>
      </div>
    </div>
  )
}

function WorkspaceChip({ workspaceId }: { workspaceId: string }) {
  const workspace = useWorkspaceFromStore(workspaceId)
  if (!workspace) return <span className="font-medium text-foreground/85">this workspace</span>
  return (
    <span className="inline-flex min-w-0 items-center gap-[5px] font-medium text-foreground/85">
      <WorkspaceIcon workspaceId={workspace.id} iconKey={workspace.iconKey} size={16} />
      <span className="truncate">{workspace.name}</span>
    </span>
  )
}

function Chip({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <span
      className={cn(
        "inline-flex h-[22px] items-center gap-1 rounded-control bg-muted px-2 text-[12.5px] font-medium text-foreground/80",
        className
      )}
    >
      {children}
    </span>
  )
}

function RoleChip({ role, was }: { role: WorkspaceRoleSlug; was?: boolean }) {
  const admin = isAdminRole(role)
  return (
    <Chip
      className={cn(
        was && "bg-transparent text-muted-foreground shadow-[inset_0_0_0_1px_hsl(var(--border))]",
        !was && admin && "bg-primary text-primary-foreground shadow-[0_1px_2px_hsl(var(--primary)/0.35)]"
      )}
    >
      {admin && <Shield className="size-3" aria-hidden="true" />}
      <span className="capitalize">{roleLabel(role)}</span>
    </Chip>
  )
}

function ProviderGlyph({ provider }: { provider: WorkspaceIntegrationProvider }) {
  if (provider === "github") return <Github className="size-5" aria-hidden="true" />
  return (
    <svg viewBox="0 0 24 24" className="size-[18px]" aria-hidden="true">
      <path
        fill="currentColor"
        d="M2.886 4.18A11.982 11.982 0 0 1 11.1 0C17.59 0 22.85 5.26 22.85 11.75c0 3.335-1.39 6.346-3.622 8.485L2.886 4.18ZM1.817 5.626l16.556 16.556c-.524.33-1.075.62-1.65.866L.951 7.277c.247-.575.537-1.126.866-1.65ZM.322 9.163l14.515 14.515c-.71.172-1.443.282-2.195.322L0 11.358a12 12 0 0 1 .322-2.195Zm-.17 4.862 9.823 9.824a12.02 12.02 0 0 1-9.824-9.824Z"
      />
    </svg>
  )
}

function Fact({
  tone,
  icon: Icon,
  children,
  trailing,
}: {
  tone: "gain" | "lose" | "keep"
  icon: LucideIcon
  children: ReactNode
  trailing?: ReactNode
}) {
  return (
    <div className={cn("flex items-start gap-2.5 text-[13px] leading-5", FACT_CLASS[tone].row)}>
      <span className={cn("grid size-5 shrink-0 place-items-center rounded-control", FACT_CLASS[tone].icon)}>
        <Icon className="size-3" aria-hidden="true" />
      </span>
      <span
        className={cn(
          "min-w-0 flex-1 [&_strong]:font-semibold [&_strong]:text-foreground",
          tone === "keep" && "[&_strong]:font-medium [&_strong]:text-foreground/80"
        )}
      >
        {children}
      </span>
      {trailing}
    </div>
  )
}

function SampleChips({ names, more, mono }: { names: string[]; more: number; mono?: boolean }) {
  if (names.length === 0 && more <= 0) return null
  return (
    <span className="mt-[5px] flex flex-wrap gap-1">
      {names.map((label, index) => (
        <span
          key={`${label}-${index}`}
          className={cn(
            "inline-flex h-5 max-w-full items-center truncate whitespace-nowrap rounded-inline bg-muted px-1.5 text-[12px] text-foreground/75",
            mono && "font-mono text-[11.5px]"
          )}
        >
          {label}
        </span>
      ))}
      {more > 0 && (
        <span className="inline-flex h-5 items-center px-0.5 text-[12px] text-muted-foreground">+{more}</span>
      )}
    </span>
  )
}

function SampleFact({
  sample,
  icon,
  one,
  many,
  verb,
}: {
  sample: NamedSample
  icon: LucideIcon
  one: string
  many: string
  verb: string
}) {
  if (sample.count === 0) return null
  return (
    <Fact tone="lose" icon={icon}>
      <strong>{plural(sample.count, one, many)}</strong> {verb}
      <SampleChips names={sample.names} more={sample.count - sample.names.length} mono />
    </Fact>
  )
}

function FactList({ children, split }: { children: ReactNode; split?: boolean }) {
  return (
    <div
      className={cn(
        "mt-3.5 grid gap-[9px] border-t border-dashed border-border pt-3",
        split && "grid-cols-1 sm:grid-cols-2 sm:gap-x-5"
      )}
    >
      {children}
    </div>
  )
}

function SubjectFacts({ subject, workspaceId }: { subject: AgentApprovalSubject; workspaceId: string }) {
  switch (subject.kind) {
    case "removeMember":
      return <RemoveMemberFacts subject={subject} workspaceId={workspaceId} />
    case "inviteMembers":
      return (
        <FactList>
          {subject.emails.map((email) => (
            <div key={email} className="flex min-w-0 items-center gap-2.5 text-[13px] text-foreground/90">
              <span className="grid size-5 shrink-0 place-items-center rounded-inline bg-muted text-[10px] font-medium uppercase">
                {email.charAt(0)}
              </span>
              <span className="min-w-0 truncate">{email}</span>
            </div>
          ))}
        </FactList>
      )
    case "changeMemberRole":
      if (subject.gainedScopes.length === 0) return null
      return (
        <FactList>
          {subject.gainedScopes.map((scope) => (
            <Fact key={scope} tone="gain" icon={Plus}>
              <strong>{scopeLabel(scope)}</strong>
            </Fact>
          ))}
        </FactList>
      )
    case "archiveBot":
      return <ArchiveBotFacts subject={subject} workspaceId={workspaceId} />
    case "grantKeyAdminScopes":
      return <GrantKeyFacts subject={subject} />
    case "disconnectIntegration":
      if (subject.repositories.count === 0) return null
      return (
        <FactList>
          <SampleFact sample={subject.repositories} icon={FolderGit2} one="repo" many="repos" verb="disconnected" />
        </FactList>
      )
  }
}

function RemoveMemberFacts({
  subject,
  workspaceId,
}: {
  subject: Extract<AgentApprovalSubject, { kind: "removeMember" }>
  workspaceId: string
}) {
  const workspace = useWorkspaceFromStore(workspaceId)
  return (
    <FactList split>
      <div className="grid content-start gap-[9px]">
        <Fact tone="lose" icon={LogOut}>
          <strong>Access to {workspace?.name ?? "the workspace"}</strong> ends now
        </Fact>
        <SampleFact sample={subject.revokedKeys} icon={KeyRound} one="API key" many="API keys" verb="revoked" />
      </div>
      <div className="grid content-start gap-[9px]">
        <Fact tone="keep" icon={MessageSquare}>
          <strong>{plural(subject.messageCount, "message", "messages")}</strong> stay
        </Fact>
        <Fact tone="keep" icon={RotateCcw}>
          <strong>
            {plural(subject.channelCount, "channel", "channels")}, {plural(subject.dmCount, "DM", "DMs")}
          </strong>{" "}
          if invited back
        </Fact>
      </div>
    </FactList>
  )
}

function ArchiveBotFacts({
  subject,
  workspaceId,
}: {
  subject: Extract<AgentApprovalSubject, { kind: "archiveBot" }>
  workspaceId: string
}) {
  const streams = useWorkspaceStreams(workspaceId)
  const visible: string[] = []
  for (const id of subject.channelStreamIds) {
    if (visible.length >= AGENT_APPROVAL_NAMES_MAX) break
    const stream = streams.find((row) => row.id === id)
    if (!stream) continue
    const parts = streamChipParts(stream.type, streamLabel(stream))
    visible.push(`${parts.prefix ?? ""}${parts.label}`)
  }
  const channelCount = subject.channelStreamIds.length
  if (subject.revokedKeys.count === 0 && channelCount === 0) return null
  return (
    <FactList>
      <SampleFact sample={subject.revokedKeys} icon={KeyRound} one="API key" many="API keys" verb="revoked" />
      {channelCount > 0 && (
        <Fact tone="lose" icon={ChannelIcon}>
          <strong>{plural(channelCount, "channel", "channels")}</strong> left
          <SampleChips names={visible} more={channelCount - visible.length} />
        </Fact>
      )}
    </FactList>
  )
}

function ScopeChipsFact({
  scopes,
  icon,
  label,
}: {
  scopes: WorkspacePermissionSlug[]
  icon: LucideIcon
  label: string
}) {
  if (scopes.length === 0) return null
  const shown = scopes.slice(0, KEPT_SCOPES_SHOWN).map(scopeLabel)
  return (
    <Fact tone="keep" icon={icon}>
      <span className="sr-only">{label} </span>
      <span className="-mt-[5px] block">
        <SampleChips names={shown} more={scopes.length - shown.length} />
      </span>
    </Fact>
  )
}

function GrantKeyFacts({ subject }: { subject: Extract<AgentApprovalSubject, { kind: "grantKeyAdminScopes" }> }) {
  return (
    <FactList>
      {subject.addedScopes.map((scope) => (
        <Fact
          key={scope}
          tone="gain"
          icon={Plus}
          trailing={
            <span className="ml-auto whitespace-nowrap pl-2 font-mono text-[11.5px] text-muted-foreground">
              {scope}
            </span>
          }
        >
          <strong>{scopeLabel(scope)}</strong>
        </Fact>
      ))}
      <ScopeChipsFact scopes={subject.alsoGrantedScopes} icon={Plus} label="Also gets" />
      <ScopeChipsFact scopes={subject.keptScopes} icon={Check} label="Keeps" />
      <ExpiryFact expiresAt={subject.expiresAt} />
    </FactList>
  )
}

function ExpiryFact({ expiresAt }: { expiresAt: string | null }) {
  if (!expiresAt) {
    return (
      <Fact tone="keep" icon={CalendarClock}>
        <strong>No expiry</strong>
      </Fact>
    )
  }
  const date = new Date(expiresAt)
  const days = Math.max(0, Math.ceil((date.getTime() - Date.now()) / DAY_MS))
  return (
    <Fact tone="keep" icon={CalendarClock}>
      <strong>{formatShortMonthDay(date, true)}</strong> in {plural(days, "day", "days")}
    </Fact>
  )
}
