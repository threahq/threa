import { useState, useMemo, useCallback, type ReactNode } from "react"
import { useQuery, useQueryClient } from "@tanstack/react-query"
import { useActionMutation } from "@/hooks/use-action-mutation"
import { Input } from "@/components/ui/input"
import {
  SETTING_CONTROL_HEIGHT,
  SettingPeopleList,
  SettingAddButton,
  SettingEmptyNote,
  SettingRemoveButton,
  SettingRow,
  SettingsSection,
  settingIds,
  SettingBadge,
  SETTING_ITEM_DIVIDERS,
} from "@/components/settings/setting-primitives"
import { SETTING_MUTED_NOTE_TEXT } from "@/components/settings/setting-text"
import { SearchableSelect } from "@/components/ui/searchable-select"
import { ActorAvatar } from "@/components/actor-avatar"
import {
  ResponsiveAlertDialog,
  ResponsiveAlertDialogAction,
  ResponsiveAlertDialogCancel,
  ResponsiveAlertDialogContent,
  ResponsiveAlertDialogDescription,
  ResponsiveAlertDialogFooter,
  ResponsiveAlertDialogHeader,
  ResponsiveAlertDialogTitle,
} from "@/components/ui/responsive-alert-dialog"
import { useAddStreamMember, useRemoveStreamMember, streamKeys } from "@/hooks"
import { useCachedWorkspaceBootstrap } from "@/hooks/use-workspaces"
import { useInviteActor, useRevokeActor } from "@/hooks/use-e2e-actors"
import { useStreamService } from "@/contexts"
import { botsApi } from "@/api/bots"
import { isPickableUser, useWorkspaceUsers, useWorkspaceBots } from "@/stores/workspace-store"
import { rankMatches } from "@/lib/match-score"
import { hasPermission } from "@/lib/permissions"
import {
  roleDisplayName,
  StreamTypes,
  WORKSPACE_PERMISSION_SCOPES,
  type Stream,
  type StreamMember,
  type WorkspaceRoleSlug,
  isChannelLike,
} from "@threahq/types"
import { toast } from "sonner"

interface MembersTabProps {
  workspaceId: string
  streamId: string
  currentUserId: string
}

export function MembersTab({ workspaceId, streamId, currentUserId }: MembersTabProps) {
  const streamService = useStreamService()
  const [search, setSearch] = useState("")
  const addMutation = useAddStreamMember(workspaceId, streamId)
  const removeMutation = useRemoveStreamMember(workspaceId, streamId)

  // Fetch stream bootstrap if not cached (e.g. settings opened from sidebar without viewing stream).
  // staleTime: Infinity so this observer never refetches existing data — useStreamBootstrap's
  // observer (staleTime: 0) will still re-run its queryFn (which includes socket room joining)
  // when the user navigates to the stream.
  // eslint-disable-next-line threa/bootstrap-cache-read -- fetches members when settings open before the stream view
  const { data: bootstrap, isPending: membersLoading } = useQuery({
    queryKey: streamKeys.bootstrap(workspaceId, streamId),
    queryFn: () => streamService.bootstrap(workspaceId, streamId),
    staleTime: Infinity,
  })
  const workspaceBootstrap = useCachedWorkspaceBootstrap(workspaceId)
  const workspaceUsers = useWorkspaceUsers(workspaceId)

  const streamType = bootstrap?.stream?.type
  const streamMembers = bootstrap?.members ?? []
  const canManageMembers = hasPermission(
    workspaceBootstrap?.viewerPermissions,
    WORKSPACE_PERMISSION_SCOPES.MEMBERS_WRITE
  )
  const channelLike = bootstrap?.stream ? isChannelLike(bootstrap.stream) : false
  const canAddUserMembers = canManageMembers && channelLike

  // Bots can be managed on all stream types that have a members tab.
  // Threads inherit bot access from their root, so the UI is read-only.
  const canManageBots = canManageMembers && streamType !== undefined
  const botsReadOnly = streamType === StreamTypes.THREAD

  const streamMemberIds = useMemo(() => new Set(streamMembers.map((m) => m.memberId)), [streamMembers])

  const enrichedMembers = useMemo(() => {
    const enriched = streamMembers
      .map((sm) => {
        const workspaceUser = workspaceUsers.find((u) => u.id === sm.memberId)
        return workspaceUser
          ? { ...sm, name: workspaceUser.name, slug: workspaceUser.slug, role: workspaceUser.role }
          : null
      })
      .filter(Boolean) as (StreamMember & { name: string; slug: string; role: WorkspaceRoleSlug })[]
    return enriched.sort((a, b) => (a.name || a.slug).localeCompare(b.name || b.slug))
  }, [streamMembers, workspaceUsers])

  const filtering = search.trim() !== ""
  const filteredMembers = useMemo(
    () => rankMatches(enrichedMembers, search, (m) => ({ labels: [m.name, m.slug] })),
    [enrichedMembers, search]
  )
  let emptyNote: string | null = null
  if (!membersLoading && filteredMembers.length === 0) emptyNote = filtering ? "No members match." : "No members yet."

  const availableToAdd = useMemo(() => {
    return workspaceUsers
      .filter((m) => isPickableUser(m) && !streamMemberIds.has(m.id))
      .sort((a, b) => (a.name || a.slug).localeCompare(b.name || b.slug))
  }, [workspaceUsers, streamMemberIds])

  const handleAdd = useCallback(
    (user: (typeof workspaceUsers)[number]) => {
      if (!canManageMembers) return
      addMutation.mutate(user.id, {
        onError: () => toast.error("Failed to add member"),
      })
    },
    [addMutation, canManageMembers]
  )

  const [removeMemberId, setRemoveMemberId] = useState<string | null>(null)
  const removeMemberName = removeMemberId
    ? (enrichedMembers.find((m) => m.memberId === removeMemberId)?.name ?? removeMemberId)
    : null

  const handleRemove = () => {
    if (!removeMemberId) return
    removeMutation.mutate(removeMemberId, {
      onError: () => toast.error("Failed to remove member"),
    })
    setRemoveMemberId(null)
  }

  return (
    <div>
      <SettingsSection section="stream-people">
        <SettingRow
          setting="stream-members"
          labelFor={false}
          description={
            membersLoading ? (
              <DescriptionSkeleton />
            ) : (
              `${enrichedMembers.length} ${enrichedMembers.length === 1 ? "member" : "members"}`
            )
          }
          control={
            canAddUserMembers &&
            availableToAdd.length > 0 && (
              <SearchableSelect
                items={availableToAdd}
                value={null}
                onChange={handleAdd}
                getKey={(u) => u.id}
                getKeywords={(u) => [u.name, u.slug, `@${u.slug}`]}
                searchPlaceholder="Search workspace users"
                emptyMessage="No matching users"
                align="end"
                contentClassName="w-72"
                trigger={<SettingAddButton>Add member</SettingAddButton>}
                renderItem={(user) => (
                  <>
                    <ActorAvatar
                      actorId={user.id}
                      actorType="user"
                      workspaceId={workspaceId}
                      size="xs"
                      alt={user.name || user.slug}
                    />
                    <span className="truncate text-sm font-medium">{user.name || user.slug}</span>
                    <span className="ml-auto shrink-0 text-xs text-muted-foreground">@{user.slug}</span>
                  </>
                )}
              />
            )
          }
        >
          <div className="space-y-2">
            <Input
              placeholder="Filter members"
              aria-label="Filter members"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              className={SETTING_CONTROL_HEIGHT}
            />

            <SettingPeopleList>
              {filteredMembers.map((member) => {
                const name = member.name || member.slug
                return (
                  <li key={member.memberId} className={LIST_ITEM}>
                    <ActorIdentity
                      avatar={
                        <ActorAvatar
                          actorId={member.memberId}
                          actorType="user"
                          workspaceId={workspaceId}
                          size="sm"
                          alt={name}
                        />
                      }
                      name={name}
                      slug={member.slug}
                    />
                    <div className="flex shrink-0 items-center gap-1">
                      <SettingBadge>{roleDisplayName(member.role)}</SettingBadge>
                      {canManageMembers && member.memberId !== currentUserId && (
                        <SettingRemoveButton
                          label={`Remove ${name}`}
                          onClick={() => setRemoveMemberId(member.memberId)}
                          disabled={removeMutation.isPending}
                        />
                      )}
                    </div>
                  </li>
                )
              })}
            </SettingPeopleList>
            {emptyNote && <SettingEmptyNote>{emptyNote}</SettingEmptyNote>}
            {canAddUserMembers && availableToAdd.length === 0 && (
              <SettingEmptyNote>Everyone in the workspace is a member.</SettingEmptyNote>
            )}
          </div>
        </SettingRow>

        {canManageBots && (
          <StreamBotsSection
            workspaceId={workspaceId}
            streamId={streamId}
            readOnly={botsReadOnly}
            stream={bootstrap?.stream}
          />
        )}
      </SettingsSection>

      <ResponsiveAlertDialog open={removeMemberId !== null} onOpenChange={(open) => !open && setRemoveMemberId(null)}>
        <ResponsiveAlertDialogContent>
          <ResponsiveAlertDialogHeader>
            <ResponsiveAlertDialogTitle>Remove member?</ResponsiveAlertDialogTitle>
            <ResponsiveAlertDialogDescription>
              Are you sure you want to remove {removeMemberName} from this stream?
            </ResponsiveAlertDialogDescription>
          </ResponsiveAlertDialogHeader>
          <ResponsiveAlertDialogFooter>
            <ResponsiveAlertDialogCancel>Cancel</ResponsiveAlertDialogCancel>
            <ResponsiveAlertDialogAction onClick={handleRemove}>Remove</ResponsiveAlertDialogAction>
          </ResponsiveAlertDialogFooter>
        </ResponsiveAlertDialogContent>
      </ResponsiveAlertDialog>
    </div>
  )
}

export function StreamBotsSection({
  workspaceId,
  streamId,
  readOnly,
  stream,
}: {
  workspaceId: string
  streamId: string
  readOnly?: boolean
  stream?: Stream
}) {
  const queryClient = useQueryClient()
  const allBots = useWorkspaceBots(workspaceId)
  const { invite, isInviting, isUnlocked } = useInviteActor(workspaceId, streamId)
  const { revoke, isRevoking } = useRevokeActor(workspaceId, streamId)

  // On an E2E scratchpad the stream key must be wrapped to the bot before it can
  // participate; that grant is the owner's deliberate act, so it goes behind a
  // confirm instead of the silent plaintext grant. Wrapping needs the owner's
  // unlocked session, so the affordance is gated on it (as renaming is) — adding
  // while locked would list the bot as a member it can't yet decrypt for.
  const isE2e = stream?.e2eEnabled === true
  const e2eLocked = isE2e && !isUnlocked
  const [pendingGrantBot, setPendingGrantBot] = useState<(typeof allBots)[number] | null>(null)
  const [pendingRevokeBot, setPendingRevokeBot] = useState<(typeof allBots)[number] | null>(null)

  const streamBotsQueryKey = ["stream-bots", workspaceId, streamId]
  const { data: grantedBotIds = [] } = useQuery({
    queryKey: streamBotsQueryKey,
    queryFn: () => botsApi.listStreamBots(workspaceId, streamId),
  })

  const grantedBotIdSet = useMemo(() => new Set(grantedBotIds), [grantedBotIds])

  const botsWithAccess = useMemo(
    () => allBots.filter((b) => grantedBotIdSet.has(b.id)).sort((a, b) => a.name.localeCompare(b.name)),
    [allBots, grantedBotIdSet]
  )

  const availableToGrant = useMemo(
    () =>
      allBots.filter((b) => !b.archivedAt && !grantedBotIdSet.has(b.id)).sort((a, b) => a.name.localeCompare(b.name)),
    [allBots, grantedBotIdSet]
  )

  const grantMutation = useActionMutation({
    mutationFn: (botId: string) => botsApi.grantStreamAccess(workspaceId, botId, streamId),
    resultShownBy: "refetch: onSuccess invalidates the stream's bots",
    onSuccess: () => queryClient.invalidateQueries({ queryKey: streamBotsQueryKey }),
    onError: () => toast.error("Failed to add bot"),
  })

  const revokeMutation = useActionMutation({
    mutationFn: (botId: string) => botsApi.revokeStreamAccess(workspaceId, botId, streamId),
    resultShownBy: "refetch: onSuccess invalidates the stream's bots",
    onSuccess: () => queryClient.invalidateQueries({ queryKey: streamBotsQueryKey }),
    onError: () => toast.error("Failed to remove bot"),
  })

  const handleSelectBot = useCallback(
    (bot: (typeof allBots)[number]) => {
      if (isE2e) {
        setPendingGrantBot(bot)
      } else {
        grantMutation.mutate(bot.id)
      }
    },
    [isE2e, grantMutation]
  )

  const confirmE2eGrant = useCallback(async () => {
    if (!pendingGrantBot) return
    const bot = pendingGrantBot
    setPendingGrantBot(null)
    try {
      const alreadyActor = stream?.e2eActors?.some((a) => a.kind === "bot" && a.actorId === bot.id) ?? false
      // Roll + wrap the stream key to the bot so it can decrypt. Skipped when the
      // actor row already exists (re-granting after a channel revoke) — a second
      // invite would 409. A locked session records the actor unwrapped and warns
      // (handled inside useInviteActor); the re-key happens when next unlocked.
      if (!alreadyActor) await invite("bot", bot.id)
      // Standing channel grant so the bot lists here and can write back its turn.
      await grantMutation.mutateAsync(bot.id)
    } catch {
      // invite() and the grant mutation each surface their own error toast.
    }
  }, [pendingGrantBot, stream?.e2eActors, invite, grantMutation])

  const isE2eActor = useCallback(
    (botId: string) => stream?.e2eActors?.some((a) => a.kind === "bot" && a.actorId === botId) ?? false,
    [stream?.e2eActors]
  )

  const handleRemoveBot = useCallback(
    (bot: (typeof allBots)[number]) => {
      // Dropping the channel grant alone would leave the bot wrapped into the
      // stream key, still able to read every message it syncs. On an E2E
      // scratchpad removal is a revoke, and it goes behind a confirm because
      // the re-key it triggers is not undoable by re-adding.
      if (isE2eActor(bot.id)) setPendingRevokeBot(bot)
      else revokeMutation.mutate(bot.id)
    },
    [isE2eActor, revokeMutation]
  )

  const confirmE2eRevoke = useCallback(async () => {
    if (!pendingRevokeBot) return
    const bot = pendingRevokeBot
    setPendingRevokeBot(null)
    try {
      await revoke("bot", bot.id)
      await revokeMutation.mutateAsync(bot.id)
    } catch {
      // revoke() and the mutation each surface their own error toast.
    }
  }, [pendingRevokeBot, revoke, revokeMutation])

  const ids = settingIds("stream-bots")
  const canAdd = !readOnly && availableToGrant.length > 0
  let inactive: string | undefined
  if (readOnly) inactive = "Threads use their parent's bots."
  else if (canAdd && e2eLocked) inactive = "Unlock this scratchpad’s encryption to add a bot."

  let list: ReactNode
  if (botsWithAccess.length > 0) {
    list = (
      <ul className={SETTING_ITEM_DIVIDERS}>
        {botsWithAccess.map((bot) => (
          <li key={bot.id} className={LIST_ITEM}>
            <ActorIdentity
              avatar={
                <ActorAvatar actorId={bot.id} actorType="bot" workspaceId={workspaceId} size="sm" alt={bot.name} />
              }
              name={bot.name}
              slug={bot.slug}
            />
            {!readOnly && (
              <SettingRemoveButton
                label={`Remove ${bot.name}`}
                onClick={() => handleRemoveBot(bot)}
                disabled={revokeMutation.isPending || isRevoking}
              />
            )}
          </li>
        ))}
      </ul>
    )
  } else {
    list = (
      <SettingEmptyNote>{allBots.length === 0 ? "No bots in this workspace yet." : "No bots yet."}</SettingEmptyNote>
    )
  }

  return (
    <SettingRow
      setting="stream-bots"
      labelFor={false}
      inactive={inactive}
      control={
        canAdd && (
          <SearchableSelect
            items={availableToGrant}
            value={null}
            onChange={handleSelectBot}
            getKey={(b) => b.id}
            getKeywords={(b) => [b.name, b.slug ?? "", b.slug ? `@${b.slug}` : ""].filter(Boolean)}
            searchPlaceholder="Search bots"
            emptyMessage="No matching bots"
            align="end"
            contentClassName="w-72"
            trigger={
              <SettingAddButton
                disabled={grantMutation.isPending || isInviting || e2eLocked}
                aria-describedby={inactive ? ids.reason : undefined}
              >
                Add bot
              </SettingAddButton>
            }
            renderItem={(bot) => (
              <>
                <ActorAvatar actorId={bot.id} actorType="bot" workspaceId={workspaceId} size="xs" alt={bot.name} />
                <span className="text-sm font-medium truncate">{bot.name}</span>
                {bot.slug && <span className="ml-auto text-xs text-muted-foreground shrink-0">@{bot.slug}</span>}
              </>
            )}
          />
        )
      }
    >
      <div className="space-y-2">
        {list}
        {!readOnly && allBots.length > 0 && availableToGrant.length === 0 && (
          <SettingEmptyNote>Every bot in the workspace has access.</SettingEmptyNote>
        )}

        <ResponsiveAlertDialog
          open={pendingGrantBot !== null}
          onOpenChange={(open) => !open && setPendingGrantBot(null)}
        >
          <ResponsiveAlertDialogContent>
            <ResponsiveAlertDialogHeader>
              <ResponsiveAlertDialogTitle>
                Add {pendingGrantBot?.name} to this encrypted scratchpad?
              </ResponsiveAlertDialogTitle>
              <ResponsiveAlertDialogDescription>
                This bot will be able to read every message in this end-to-end encrypted scratchpad. Only add bots you
                trust with this conversation.
              </ResponsiveAlertDialogDescription>
            </ResponsiveAlertDialogHeader>
            <ResponsiveAlertDialogFooter>
              <ResponsiveAlertDialogCancel>Cancel</ResponsiveAlertDialogCancel>
              <ResponsiveAlertDialogAction onClick={confirmE2eGrant}>Add bot</ResponsiveAlertDialogAction>
            </ResponsiveAlertDialogFooter>
          </ResponsiveAlertDialogContent>
        </ResponsiveAlertDialog>

        <ResponsiveAlertDialog
          open={pendingRevokeBot !== null}
          onOpenChange={(open) => !open && setPendingRevokeBot(null)}
        >
          <ResponsiveAlertDialogContent>
            <ResponsiveAlertDialogHeader>
              <ResponsiveAlertDialogTitle>
                Remove {pendingRevokeBot?.name} from this encrypted scratchpad?
              </ResponsiveAlertDialogTitle>
              <ResponsiveAlertDialogDescription>
                It loses access to everything sent from now on, and the copies of the key it was given are deleted.
                Messages it already downloaded stay readable to it. Adding it back grants it the conversation again.
              </ResponsiveAlertDialogDescription>
            </ResponsiveAlertDialogHeader>
            <ResponsiveAlertDialogFooter>
              <ResponsiveAlertDialogCancel>Cancel</ResponsiveAlertDialogCancel>
              <ResponsiveAlertDialogAction onClick={confirmE2eRevoke}>Remove bot</ResponsiveAlertDialogAction>
            </ResponsiveAlertDialogFooter>
          </ResponsiveAlertDialogContent>
        </ResponsiveAlertDialog>
      </div>
    </SettingRow>
  )
}

/** Holds the count line's height while the members load, so neither a count nor an empty note is claimed early. */
function DescriptionSkeleton() {
  return (
    <span aria-hidden className="inline-block h-3 w-20 rounded-md bg-muted align-middle motion-safe:animate-pulse" />
  )
}

/** A list item: flush to the row's text, one divider between items, a 44px target. */
const LIST_ITEM = "flex min-h-11 items-center justify-between gap-2 py-2"

/** Name then handle, wrapping onto a second line on narrow widths instead of cutting either. */
function ActorIdentity({ avatar, name, slug }: { avatar: ReactNode; name: string; slug?: string | null }) {
  return (
    <div className="flex min-w-0 items-center gap-2.5">
      {avatar}
      <div className="flex min-w-0 flex-wrap items-baseline gap-x-1.5 [overflow-wrap:anywhere]">
        <span className="text-sm font-medium">{name}</span>
        {slug && <span className={SETTING_MUTED_NOTE_TEXT}>@{slug}</span>}
      </div>
    </div>
  )
}
