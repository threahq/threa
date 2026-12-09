import { useMemo } from "react"
import { StreamTypes } from "@threahq/types"
import { isDraftId } from "@/hooks"
import { useCanManageChannels } from "@/lib/use-can-manage-channels"
import { isToleranceMatch, rankMatchesScored, scoreMatch } from "@/lib/match-score"
import { useSettingsVisibility } from "@/components/settings/use-settings-visibility"
import { commands, paneCommands, type Command, type CommandContext } from "./commands"
import { draftStreamCommands, streamCommands } from "./stream-commands"
import type { ModeResult, QuickSwitcherItem } from "./types"
import { useSettingItems } from "./use-setting-items"

const TIMELINE_STREAM_COMMAND_IDS = new Set(["stream-create-snippet", "stream-settings", "stream-agenda"])
const MAX_SETTING_ITEMS = 5

interface UseCommandItemsParams {
  query: string
  commandContext: CommandContext
}

function rankCommandsScored(candidates: Command[], query: string) {
  return rankMatchesScored(candidates, query, (command) => ({
    labels: [command.label],
    keywords: [command.id, ...(command.keywords ?? [])],
  }))
}

export function rankGroups(query: string, groups: readonly Command[][]): Command[][] {
  const scored = groups.map((group) => rankCommandsScored(group, query))
  const hasRealMatch = scored.some((group) => group.some((entry) => !isToleranceMatch(entry.score)))
  if (!hasRealMatch) return scored.map((group) => group.map((entry) => entry.item))
  return scored.map((group) => group.filter((entry) => !isToleranceMatch(entry.score)).map((entry) => entry.item))
}

function labelMatches(query: string, label: string): boolean {
  const score = scoreMatch(query, [label])
  return score !== Infinity && !isToleranceMatch(score)
}

function settingsLead(query: string, commandLabels: readonly string[], settingLabels: readonly string[]) {
  return (
    settingLabels.some((label) => labelMatches(query, label)) &&
    !commandLabels.some((label) => labelMatches(query, label))
  )
}

export function useCommandItems({ query, commandContext }: UseCommandItemsParams): ModeResult {
  const canManageChannels = useCanManageChannels(commandContext.workspaceId)
  const settingsVisibility = useSettingsVisibility(commandContext.workspaceId)
  const settingItems = useSettingItems({
    workspaceId: commandContext.workspaceId,
    query,
    currentStreamId: commandContext.currentStreamId,
    limit: MAX_SETTING_ITEMS,
    closeDialog: commandContext.closeDialog,
    openSettings: commandContext.openSettings,
    openStreamSettings: commandContext.openStreamSettings,
  })
  const items = useMemo(() => {
    const { currentStreamId, currentStreamName } = commandContext

    const toItem = (command: Command, group: string): QuickSwitcherItem => ({
      id: command.id,
      label: command.label,
      icon: command.icon,
      group,
      href: command.path && `/w/${commandContext.workspaceId}${command.path}`,
      onSelect: () => {
        command.action(commandContext)
      },
    })

    let contextualCommands: Command[] = []
    if (currentStreamId) {
      const isDoc = commandContext.currentStreamType === StreamTypes.DOC
      contextualCommands = isDraftId(currentStreamId) ? draftStreamCommands : streamCommands
      contextualCommands = contextualCommands.filter(
        (c) =>
          (!isDoc || !TIMELINE_STREAM_COMMAND_IDS.has(c.id)) &&
          (c.id !== "stream-archive" || commandContext.currentStreamArchived === false) &&
          (c.id !== "stream-unarchive" || commandContext.currentStreamArchived === true) &&
          (c.id !== "stream-open-aside" || !!commandContext.openAside) &&
          (c.id !== "stream-members" || !!commandContext.openStreamMembers) &&
          (c.id !== "stream-new-doc" || !!commandContext.createDoc) &&
          (c.id !== "stream-settle" || !!commandContext.settleStream)
      )
    }
    const contextualGroup = currentStreamName ? `This stream — ${currentStreamName}` : "This stream"
    const shownPaneCommands = paneCommands.filter(
      (c) =>
        (c.id !== "pane-close" || !!commandContext.closePane) &&
        (c.id !== "pane-close-others" || !!commandContext.closeOtherPanes) &&
        (c.id !== "pane-close-all" || !!commandContext.closeAllPanes)
    )
    const globalCommands = commands.filter(
      (c) =>
        (!c.id.startsWith("settings-") || settingsVisibility.tabs.some((tab) => c.id === `settings-${tab}`)) &&
        (c.id !== "new-channel" || canManageChannels) &&
        (c.id !== "new-doc" || !!commandContext.createTopLevelDoc)
    )
    const [rankedContextual, rankedPanes, rankedGlobal] = rankGroups(query, [
      contextualCommands,
      shownPaneCommands,
      globalCommands,
    ])
    const contextualItems = rankedContextual.map((c) => toItem(c, contextualGroup))
    const paneItems = rankedPanes.map((c) => toItem(c, "Panes"))

    const globalItems = rankedGlobal.map((c) => toItem(c, "Commands"))

    const commandItems = [...contextualItems, ...paneItems, ...globalItems]
    const lead = settingsLead(
      query,
      commandItems.map((item) => item.label),
      settingItems.map((item) => item.label)
    )
    return lead ? [...settingItems, ...commandItems] : [...commandItems, ...settingItems]
  }, [query, commandContext, canManageChannels, settingsVisibility, settingItems])

  return {
    items,
    emptyMessage: "No commands found.",
  }
}
