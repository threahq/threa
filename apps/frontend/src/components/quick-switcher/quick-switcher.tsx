import {
  useState,
  useEffect,
  useMemo,
  useCallback,
  useRef,
  useImperativeHandle,
  type MutableRefObject,
  type RefObject,
} from "react"
import { useCachedStreamBootstrap } from "@/hooks/use-cached-stream-bootstrap"
import { streamHydrationFallback } from "@/sync/bootstrap-contract"
import { useEffectiveArchived } from "@/hooks/use-effective-archived"
import { isUtilityStream, offersArchiveToggle } from "@/lib/streams"
import { isAsideHostType, streamTypeCapabilities } from "@threahq/types"
import { useNavigate } from "react-router-dom"
import { Terminal, FileText } from "@/components/icons"
import { toast } from "sonner"
import { LabelableResourceTypes } from "@threahq/types"
import { ResponsiveDialog, ResponsiveDialogContent } from "@/components/ui/responsive-dialog"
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
import {
  useDraftScratchpads,
  useArchiveStream,
  useUnarchiveStream,
  useSaveMessage,
  useStreamName,
  useUnreadCounts,
  isDraftId,
} from "@/hooks"
import {
  useWorkspaceUsers,
  useWorkspaceStreams,
  useWorkspaceStreamMemberships,
  useWorkspaceDmPeers,
} from "@/stores/workspace-store"
import { useIsMobile } from "@/hooks/use-mobile"
import { useInputMode } from "@/hooks/use-input-mode"
import { useCurrentPane, usePaneFocusLanding, usePanel, useSettings } from "@/contexts"
import { useUser } from "@/auth"
import { useCreateEncryptedScratchpad } from "@/hooks/use-create-encrypted-scratchpad"
import { useCreateDoc, useCreateTopLevelDoc } from "@/hooks/use-create-doc"
import { useE2eUnlockOptional } from "@/components/encryption/e2e-unlock-provider"
import { getE2eSessionState } from "@/stores/e2e-session-store"
import { useCreateChannel } from "@/components/create-channel"
import { useExplorerUrlState } from "@/components/attachment-explorer"
import { useOutcomesUrlState } from "@/components/agent-outcomes"
import { useStreamSettings } from "@/components/stream-settings/use-stream-settings"
import type { StreamSettingsTab } from "@/contexts/settings-context"
import { streamHasMembers, useStreamMembers } from "@/components/stream-settings/use-stream-members"
import { LabelPicker } from "@/components/labels/label-picker"
import { useSearchPanel } from "@/components/search/search-panel-context"
import { useStreamItems } from "./use-stream-items"
import { useCommandItems } from "./use-command-items"
import { useSettingItems } from "./use-setting-items"
import { ItemList } from "./item-list"
import { ModeTabs } from "./mode-tabs"
import { STREAM_FILTER_TYPE_OPTIONS } from "@/components/editor/triggers/filter-type-extension"
import { COMMAND_TRIGGERS, RichInput, type RichInputRef, STREAM_TRIGGERS } from "./rich-input"
import type { CommandContext, InputRequest } from "./commands"
import type { QuickSwitcherItem } from "./types"
import { clamp } from "@/lib/math-utils"
import { closePanelTab, followCurrentPanel, panelIdsOf } from "@/lib/panel-tabs"
import { landFocus } from "@/components/layout/pane-shortcuts"
import { isStandaloneApp } from "@/lib/device"
import { useNewMessage } from "@/components/composer/use-new-message"

export type QuickSwitcherMode = "stream" | "command"

interface QuickSwitcherProps {
  workspaceId: string
  open: boolean
  onOpenChange: (open: boolean) => void
  initialMode?: QuickSwitcherMode
  currentStreamId?: string | null
  openAside?: (streamId: string) => Promise<void>
}

const MODE_PREFIXES: Record<QuickSwitcherMode, string> = {
  stream: "",
  command: "> ",
}

const MODE_ICONS: Record<QuickSwitcherMode, React.ComponentType<{ className?: string }>> = {
  stream: FileText,
  command: Terminal,
}

const MODE_PLACEHOLDERS: Record<QuickSwitcherMode, string> = {
  stream: "Search streams...",
  command: "Run a command...",
}

export function deriveMode(query: string): QuickSwitcherMode {
  if (query.startsWith(">")) return "command"
  return "stream"
}

export function getDisplayQuery(query: string, mode: QuickSwitcherMode): string {
  if (mode === "command" && query.startsWith(">")) {
    return query.slice(1).trimStart()
  }
  return query
}

interface ArchiveTarget {
  streamId: string
  name: string
  isDraft: boolean
}

interface PaletteKeyHandlers {
  onEscapeKeyDown: (e: KeyboardEvent) => void
  onKeyDown: (e: React.KeyboardEvent<HTMLDivElement>) => void
}

export function QuickSwitcher({
  workspaceId,
  open,
  onOpenChange,
  initialMode,
  currentStreamId,
  openAside,
}: QuickSwitcherProps) {
  const navigate = useNavigate()
  const { createScratchpad, deleteScratchpad } = useDraftScratchpads(workspaceId)
  const archiveStream = useArchiveStream(workspaceId)
  const dialogRef = useRef<HTMLDivElement>(null)
  const keyHandlersRef = useRef<PaletteKeyHandlers>(null)
  const closeFocusRef = useRef<(() => void) | null>(null)

  const [pendingArchive, setPendingArchive] = useState<ArchiveTarget | null>(null)
  const [labelPickerStreamId, setLabelPickerStreamId] = useState<string | null>(null)

  const handleClose = useCallback(() => {
    onOpenChange(false)
  }, [onOpenChange])

  const requestArchive = useCallback(
    (target: ArchiveTarget) => {
      handleClose()
      setPendingArchive(target)
    },
    [handleClose]
  )

  const openLabelPicker = useCallback(
    (streamId: string) => {
      handleClose()
      setLabelPickerStreamId(streamId)
    },
    [handleClose]
  )

  const handleConfirmArchive = useCallback(async () => {
    if (!pendingArchive) return
    const { streamId, isDraft } = pendingArchive
    try {
      if (isDraft) {
        await deleteScratchpad(streamId)
        if (currentStreamId === streamId) navigate(`/w/${workspaceId}`)
      } else {
        await archiveStream.mutateAsync(streamId)
      }
    } catch {
      toast.error(isDraft ? "Failed to delete draft" : "Failed to archive stream")
    } finally {
      setPendingArchive(null)
    }
  }, [pendingArchive, deleteScratchpad, navigate, workspaceId, currentStreamId, archiveStream])

  const archiveIsDraft = pendingArchive?.isDraft ?? false
  const archiveStreamLabel = pendingArchive?.name ?? "this stream"

  return (
    <>
      <ResponsiveDialog open={open} onOpenChange={onOpenChange}>
        <ResponsiveDialogContent
          ref={dialogRef}
          desktopClassName="overflow-hidden p-0 gap-0 shadow-lg sm:!fixed sm:!top-[20%] sm:!translate-y-0 sm:max-w-[600px] sm:rounded-sheet sm:border"
          drawerClassName="overflow-hidden p-0"
          hideCloseButton
          onPointerDownOutside={(e) => {
            const target = e.target as HTMLElement
            if (target.closest('[role="listbox"]')) {
              e.preventDefault()
            }
          }}
          onEscapeKeyDown={(e) => keyHandlersRef.current?.onEscapeKeyDown(e)}
          onCloseAutoFocus={(e) => {
            const land = closeFocusRef.current
            closeFocusRef.current = null
            if (!land) return
            e.preventDefault()
            land()
          }}
          onKeyDown={(e) => keyHandlersRef.current?.onKeyDown(e)}
        >
          <QuickSwitcherBody
            workspaceId={workspaceId}
            initialMode={initialMode}
            currentStreamId={currentStreamId}
            openAside={openAside}
            onClose={handleClose}
            createScratchpad={createScratchpad}
            onRequestArchive={requestArchive}
            onOpenLabelPicker={openLabelPicker}
            dialogRef={dialogRef}
            keyHandlersRef={keyHandlersRef}
            closeFocusRef={closeFocusRef}
          />
        </ResponsiveDialogContent>
      </ResponsiveDialog>

      <ResponsiveAlertDialog
        open={pendingArchive !== null}
        onOpenChange={(next) => {
          if (!next) setPendingArchive(null)
        }}
      >
        <ResponsiveAlertDialogContent>
          <ResponsiveAlertDialogHeader>
            <ResponsiveAlertDialogTitle>
              {archiveIsDraft ? "Delete this draft?" : `Archive ${archiveStreamLabel}?`}
            </ResponsiveAlertDialogTitle>
            <ResponsiveAlertDialogDescription>
              {archiveIsDraft
                ? "This draft will be permanently deleted. This can't be undone."
                : "This stream will be hidden from the sidebar. You can unarchive it later."}
            </ResponsiveAlertDialogDescription>
          </ResponsiveAlertDialogHeader>
          <ResponsiveAlertDialogFooter>
            <ResponsiveAlertDialogCancel>Cancel</ResponsiveAlertDialogCancel>
            <ResponsiveAlertDialogAction onClick={handleConfirmArchive}>
              {archiveIsDraft ? "Delete" : "Archive"}
            </ResponsiveAlertDialogAction>
          </ResponsiveAlertDialogFooter>
        </ResponsiveAlertDialogContent>
      </ResponsiveAlertDialog>

      {labelPickerStreamId && (
        <LabelPicker
          workspaceId={workspaceId}
          resourceType={LabelableResourceTypes.STREAM}
          resourceId={labelPickerStreamId}
          open={labelPickerStreamId !== null}
          onOpenChange={(next) => {
            if (!next) setLabelPickerStreamId(null)
          }}
        />
      )}
    </>
  )
}

interface QuickSwitcherBodyProps {
  workspaceId: string
  initialMode?: QuickSwitcherMode
  currentStreamId?: string | null
  openAside?: (streamId: string) => Promise<void>
  onClose: () => void
  createScratchpad: CommandContext["createDraftScratchpad"]
  onRequestArchive: (target: ArchiveTarget) => void
  onOpenLabelPicker: (streamId: string) => void
  dialogRef: RefObject<HTMLDivElement | null>
  keyHandlersRef: RefObject<PaletteKeyHandlers | null>
  closeFocusRef: MutableRefObject<(() => void) | null>
}

type Opening = "here" | "side" | "window"

function openingOf(event: { metaKey: boolean; ctrlKey: boolean; shiftKey: boolean }): Opening {
  if (!event.metaKey && !event.ctrlKey) return "here"
  return event.shiftKey ? "window" : "side"
}

function QuickSwitcherBody({
  workspaceId,
  initialMode,
  currentStreamId,
  openAside,
  onClose: handleClose,
  createScratchpad,
  onRequestArchive,
  onOpenLabelPicker,
  dialogRef,
  keyHandlersRef,
  closeFocusRef,
}: QuickSwitcherBodyProps) {
  const navigate = useNavigate()
  const user = useUser()
  const { openSettings } = useSettings()
  const { openCreateChannel } = useCreateChannel()
  const { open: openExplorer } = useExplorerUrlState()
  const { open: openOutcomes } = useOutcomesUrlState()
  const { openStreamSettings } = useStreamSettings()
  const { openStreamMembers } = useStreamMembers()
  const unarchiveStream = useUnarchiveStream(workspaceId)
  const currentStreamName = useStreamName(workspaceId, currentStreamId ?? "")
  const { isInInbox, clearInbox } = useUnreadCounts(workspaceId)
  const canSettle = !!currentStreamId && isInInbox(currentStreamId)

  const allStreams = useWorkspaceStreams(workspaceId)
  const cachedStream = currentStreamId ? allStreams.find((s) => s.id === currentStreamId) : undefined
  const streamBootstrap = useCachedStreamBootstrap(workspaceId, currentStreamId, streamHydrationFallback(["stream"]))
  const currentStream = cachedStream ?? streamBootstrap?.stream
  const currentRoot = currentStream?.rootStreamId
    ? allStreams.find((s) => s.id === currentStream.rootStreamId)
    : undefined
  const { ancestorArchived } = useEffectiveArchived({
    workspaceId,
    stream: currentStream,
    fallbackArchived: streamBootstrap?.archivedAncestor,
  })
  const { enabled: canCreateDoc, run: runCreateDoc } = useCreateDoc(workspaceId, currentStream)
  const currentStreamHasMembers = streamHasMembers(currentStream)
  const { enabled: canCreateTopLevelDocEnabled, run: runCreateTopLevelDoc } = useCreateTopLevelDoc(workspaceId)
  const canCreateTopLevelDoc =
    canCreateTopLevelDocEnabled && !(currentStream && streamTypeCapabilities(currentStream.type).hostsDocs)
  const canOpenAside =
    !!openAside &&
    isAsideHostType(currentStream?.type ?? "") &&
    currentStream?.e2eEnabled !== true &&
    !currentStream?.archivedAt &&
    !currentRoot?.archivedAt
  const streams = useMemo(() => allStreams.filter((s) => !isUtilityStream(s)), [allStreams])
  const streamMemberships = useWorkspaceStreamMemberships(workspaceId)
  const users = useWorkspaceUsers(workspaceId)
  const dmPeers = useWorkspaceDmPeers(workspaceId)

  const [query, setQuery] = useState(() => (initialMode ? MODE_PREFIXES[initialMode] : ""))
  const [selectedIndex, setSelectedIndex] = useState(0)
  const [inputRequest, setInputRequest] = useState<InputRequest | null>(null)
  const [inputValue, setInputValue] = useState("")
  const [focusedTabIndex, setFocusedTabIndex] = useState<number | null>(null)
  const [showEscapeHint, setShowEscapeHint] = useState(false)
  const isSuggestionPopoverActiveRef = useRef(false)

  const mode = deriveMode(query)
  const displayQuery = getDisplayQuery(query, mode)
  const triggers = useMemo(() => {
    return (
      {
        stream: STREAM_TRIGGERS,
        command: COMMAND_TRIGGERS,
      }[mode] ?? undefined
    )
  }, [mode])

  const currentUserId = useMemo(
    () => users.find((workspaceUser) => workspaceUser.workosUserId === user?.id)?.id ?? null,
    [users, user?.id]
  )
  const canChangeCurrentStreamArchive = offersArchiveToggle(currentUserId, currentStream, currentRoot, ancestorArchived)

  const isMobile = useIsMobile()
  const isTouchInput = useInputMode() === "touch"
  const richInputRef = useRef<RichInputRef>(null)

  const { layout, closeTabs, canCloseTab, hasTabs, linkPane, openPanel } = usePanel()
  const installed = isStandaloneApp()
  const opensToTheSide = installed && hasTabs
  const modKey = navigator.platform.includes("Mac") ? "⌘" : "Ctrl+"
  const newOpening = installed ? "New window" : "New tab"
  const modEnterHint = opensToTheSide ? "Open to the side" : newOpening
  const currentPane = useCurrentPane()
  const paneLanding = usePaneFocusLanding()
  const { closePane, closeOtherPanes, closeAllPanes } = useMemo(() => {
    const closer = (ids: readonly string[]) => {
      const closing = ids.filter(canCloseTab)
      if (closing.length === 0) return undefined
      return () => {
        if (!isTouchInput) {
          const landing =
            followCurrentPanel(layout, closing.reduce(closePanelTab, layout), currentPane) ?? currentStreamId ?? null
          closeFocusRef.current = () => landFocus(paneLanding, landing)
        }
        handleClose()
        closeTabs(closing)
      }
    }
    const paneIds = panelIdsOf(layout)
    return {
      closePane: currentPane ? closer([currentPane]) : undefined,
      closeOtherPanes: closer(paneIds.filter((id) => id !== currentPane)),
      closeAllPanes: closer(paneIds),
    }
  }, [
    layout,
    currentPane,
    canCloseTab,
    closeTabs,
    handleClose,
    isTouchInput,
    paneLanding,
    closeFocusRef,
    currentStreamId,
  ])

  const handlePopoverActiveChange = useCallback((active: boolean) => {
    isSuggestionPopoverActiveRef.current = active
  }, [])

  const setMode = useCallback((newMode: QuickSwitcherMode) => {
    setQuery(MODE_PREFIXES[newMode])
    setSelectedIndex(0)
  }, [])

  const requestInput = useCallback((request: InputRequest) => {
    setInputRequest(request)
    setInputValue("")
  }, [])

  const createEncryptedScratchpadRaw = useCreateEncryptedScratchpad(workspaceId, currentUserId)
  const e2eUnlock = useE2eUnlockOptional()

  const createEncryptedScratchpad = useCallback(
    (withAriadne: boolean): Promise<string> => {
      const session = currentUserId ? getE2eSessionState(workspaceId, currentUserId) : null
      if (!e2eUnlock || !session || session.status === "unlocked") {
        return createEncryptedScratchpadRaw(withAriadne)
      }
      return new Promise<string>((resolve, reject) => {
        handleClose()
        const finish = () => createEncryptedScratchpadRaw(withAriadne).then(resolve, reject)
        if (session.status === "no-key") {
          e2eUnlock.openSetup({ onComplete: finish })
        } else {
          e2eUnlock.openUnlock({ onUnlocked: finish })
        }
      })
    },
    [workspaceId, currentUserId, e2eUnlock, createEncryptedScratchpadRaw, handleClose]
  )

  const clearInputRequest = useCallback(() => {
    setInputRequest(null)
    setInputValue("")
  }, [])

  const saveMutation = useSaveMessage(workspaceId)
  const { mutateAsync: saveTodoAsync } = saveMutation
  const createSavedTodo = useCallback(
    async (title: string): Promise<void> => {
      await saveTodoAsync({ title })
    },
    [saveTodoAsync]
  )

  const handleOpenStreamSettings = useCallback(
    (streamId: string | null, tab?: StreamSettingsTab, setting?: string) => {
      handleClose()
      openStreamSettings(streamId, tab, setting)
    },
    [handleClose, openStreamSettings]
  )

  const handleOpenStreamMembers = useCallback(
    (streamId: string) => {
      handleClose()
      openStreamMembers(streamId)
    },
    [handleClose, openStreamMembers]
  )

  const requestArchiveStream = useCallback(
    (streamId: string) => {
      onRequestArchive({
        streamId,
        name: currentStreamName ?? "this stream",
        isDraft: isDraftId(streamId),
      })
    },
    [onRequestArchive, currentStreamName]
  )

  const handleUnarchiveStream = useCallback(
    async (streamId: string) => {
      const archivedAt = currentStream?.id === streamId ? currentStream.archivedAt : null
      if (!archivedAt) {
        toast.error("Stream state changed. Try again.")
        return
      }
      handleClose()
      try {
        await unarchiveStream.mutateAsync({ streamId, archivedAt })
      } catch {
        toast.error("Failed to unarchive stream")
      }
    },
    [currentStream, handleClose, unarchiveStream]
  )

  const settleStream = useCallback(
    (streamId: string) => {
      handleClose()
      clearInbox([streamId])
    },
    [handleClose, clearInbox]
  )

  const { openSearch } = useSearchPanel()
  const handleOpenSearch = useCallback(() => openSearch(), [openSearch])

  const { openHere: openNewMessage } = useNewMessage(workspaceId)

  const commandContext: CommandContext = useMemo(
    () => ({
      workspaceId,
      navigate,
      closeDialog: handleClose,
      createDraftScratchpad: createScratchpad,
      createEncryptedScratchpad,
      openCreateChannel,
      openNewMessage,
      setMode,
      openSearch: handleOpenSearch,
      requestInput,
      openSettings,
      openExplorer,
      openOutcomes,
      currentStreamId,
      currentStreamName,
      currentStreamType: currentStream?.type,
      currentStreamArchived:
        currentStream && canChangeCurrentStreamArchive ? currentStream.archivedAt != null : undefined,
      openStreamSettings: handleOpenStreamSettings,
      openStreamMembers: currentStreamHasMembers ? handleOpenStreamMembers : undefined,
      requestArchiveStream,
      unarchiveStream: handleUnarchiveStream,
      openLabelPicker: onOpenLabelPicker,
      createSavedTodo,
      openAside: canOpenAside ? openAside : undefined,
      createDoc: canCreateDoc ? runCreateDoc : undefined,
      createTopLevelDoc: canCreateTopLevelDoc ? runCreateTopLevelDoc : undefined,
      settleStream: canSettle ? settleStream : undefined,
      closePane,
      closeOtherPanes,
      closeAllPanes,
    }),
    [
      openNewMessage,
      closePane,
      closeOtherPanes,
      closeAllPanes,
      canSettle,
      settleStream,
      canOpenAside,
      openAside,
      canCreateDoc,
      runCreateDoc,
      canCreateTopLevelDoc,
      runCreateTopLevelDoc,
      workspaceId,
      navigate,
      handleClose,
      createScratchpad,
      createEncryptedScratchpad,
      openCreateChannel,
      setMode,
      handleOpenSearch,
      requestInput,
      openSettings,
      openExplorer,
      openOutcomes,
      currentStreamId,
      currentStreamName,
      currentStream?.type,
      currentStream?.archivedAt,
      currentStreamHasMembers,
      canChangeCurrentStreamArchive,
      handleOpenStreamSettings,
      handleOpenStreamMembers,
      requestArchiveStream,
      handleUnarchiveStream,
      onOpenLabelPicker,
      createSavedTodo,
    ]
  )

  const streamResult = useStreamItems({
    workspaceId,
    query: displayQuery,
    onQueryChange: (newDisplayQuery) => setQuery(newDisplayQuery),
    navigate,
    closeDialog: handleClose,
    streams,
    streamMemberships,
    users,
    currentUserId,
    dmPeers,
  })

  const commandResult = useCommandItems({
    query: displayQuery,
    commandContext,
  })

  const streamSettingItems = useSettingItems({
    workspaceId,
    query: streamResult.searchText,
    currentStreamId,
    limit: mode === "stream" && !streamResult.hasFilters && streamResult.searchText.trim().length >= 2 ? 3 : 0,
    closeDialog: handleClose,
    openSettings,
    openStreamSettings: handleOpenStreamSettings,
  })
  const streamModeItems = useMemo(
    () =>
      streamResult.hasRealMatch
        ? [...streamResult.items, ...streamSettingItems]
        : [...streamSettingItems, ...streamResult.items],
    [streamResult.items, streamResult.hasRealMatch, streamSettingItems]
  )

  const resultByMode = { stream: { ...streamResult, items: streamModeItems }, command: commandResult }
  const currentResult = resultByMode[mode]
  const items = currentResult.items

  const handleSelectItem = useCallback(
    (item: QuickSwitcherItem, opening: Opening) => {
      if (opening === "here" || !item.href) return item.onSelect()
      const pane =
        opening === "side" && opensToTheSide ? linkPane(new URL(item.href, window.location.origin).href) : null
      if (pane === null) {
        window.open(item.href, "_blank")
        return
      }
      if (!isTouchInput) closeFocusRef.current = () => landFocus(paneLanding, pane)
      handleClose()
      openPanel(pane, { beside: currentPane ?? undefined })
    },
    [opensToTheSide, linkPane, openPanel, currentPane, isTouchInput, paneLanding, closeFocusRef, handleClose]
  )

  useEffect(() => {
    setSelectedIndex(0)
  }, [items.length, mode])

  useEffect(() => {
    setQuery(initialMode ? MODE_PREFIXES[initialMode] : "")
    setSelectedIndex(0)
    setFocusedTabIndex(null)
  }, [initialMode])

  useEffect(() => {
    if (isTouchInput) return
    requestAnimationFrame(() => {
      richInputRef.current?.focus()
    })
  }, [isTouchInput])

  useEffect(() => {
    if (isMobile) return

    const timer = setTimeout(() => {
      const focusInDialog = dialogRef.current?.contains(document.activeElement)
      if (!focusInDialog) {
        setShowEscapeHint(true)
      }
    }, 2000)

    return () => clearTimeout(timer)
  }, [isMobile, dialogRef])

  const focusInput = useCallback(() => {
    setFocusedTabIndex(null)
    if (!isTouchInput) {
      requestAnimationFrame(() => {
        richInputRef.current?.focus()
      })
    }
  }, [isTouchInput])

  const handleModeChange = useCallback(
    (newMode: QuickSwitcherMode) => {
      if (newMode !== mode) {
        setMode(newMode)
      }
    },
    [mode, setMode]
  )

  const handleInputKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLInputElement>) => {
      if (e.key === "Enter" && inputRequest) {
        e.preventDefault()
        inputRequest.onSubmit(inputValue)
        return
      }
    },
    [inputRequest, inputValue]
  )

  const ModeIcon = inputRequest?.icon ?? MODE_ICONS[mode]

  useImperativeHandle(keyHandlersRef, () => ({
    onEscapeKeyDown: (e) => {
      if (e.defaultPrevented) return

      if (isSuggestionPopoverActiveRef.current) {
        e.preventDefault()
        richInputRef.current?.closePopovers()
        return
      }
      if (currentResult.isFilterSelectActive && currentResult.closeFilterSelect) {
        e.preventDefault()
        currentResult.closeFilterSelect()
        return
      }
      if (inputRequest) {
        e.preventDefault()
        clearInputRequest()
        requestAnimationFrame(() => {
          richInputRef.current?.focus()
        })
      }
    },
    onKeyDown: (e) => {
      if (e.defaultPrevented) return

      if (isSuggestionPopoverActiveRef.current) return

      switch (true) {
        case !inputRequest && e.key === "ArrowDown":
          e.preventDefault()
          setSelectedIndex((prev) => clamp(prev + 1, 0, items.length - 1))
          if (focusedTabIndex !== null) {
            focusInput()
          }
          break
        case !inputRequest && e.key === "ArrowUp":
          e.preventDefault()
          setSelectedIndex((prev) => clamp(prev - 1, 0, items.length - 1))
          if (focusedTabIndex !== null) {
            focusInput()
          }
          break
        case !inputRequest && e.key === "Enter" && focusedTabIndex === null:
          e.preventDefault()
          const item = items[selectedIndex]
          if (!item) return
          handleSelectItem(item, openingOf(e))
          break
      }
    },
  }))

  return (
    <>
      {!inputRequest && isMobile && (
        <ModeTabs
          currentMode={mode}
          onModeChange={handleModeChange}
          focusedTabIndex={focusedTabIndex}
          onFocusedTabIndexChange={setFocusedTabIndex}
          onTabSelect={focusInput}
        />
      )}

      <div className="p-4 border-b border-border">
        <div className="flex items-center gap-3 px-4 py-3 rounded-control border border-border bg-background transition-all focus-within:border-primary/60 focus-within:shadow-[0_0_0_2px_hsl(var(--primary)/0.06)]">
          <ModeIcon className="h-4 w-4 shrink-0 opacity-50" />
          {inputRequest ? (
            <input
              value={inputValue}
              onChange={(e) => setInputValue(e.target.value)}
              onKeyDown={handleInputKeyDown}
              placeholder={inputRequest.placeholder}
              className="flex h-11 w-full rounded-control bg-transparent py-3 text-sm outline-none placeholder:text-muted-foreground disabled:cursor-not-allowed disabled:opacity-50"
              autoFocus={!isTouchInput}
              aria-label="Command input"
            />
          ) : (
            <RichInput
              ref={richInputRef}
              value={query}
              onChange={(value) => {
                const withoutRedundant = value.replace(/^(>)\s*\1/, "$1")
                const normalized = withoutRedundant.replace(/^(>)(?=\S)/, "$1 ")
                setQuery(normalized)
                setSelectedIndex(0)
              }}
              onSubmit={(event) => {
                const item = items[selectedIndex]
                if (item) {
                  handleSelectItem(item, openingOf(event))
                }
              }}
              onPopoverActiveChange={handlePopoverActiveChange}
              triggers={triggers}
              filterTypeOptions={STREAM_FILTER_TYPE_OPTIONS}
              placeholder={MODE_PLACEHOLDERS[mode]}
              ariaLabel="Quick switcher input"
              autoFocus={!isTouchInput}
            />
          )}
        </div>
      </div>

      {!inputRequest && !isMobile && (
        <ModeTabs
          currentMode={mode}
          onModeChange={handleModeChange}
          focusedTabIndex={focusedTabIndex}
          onFocusedTabIndexChange={setFocusedTabIndex}
          onTabSelect={focusInput}
        />
      )}

      {inputRequest && (
        <div className="px-4 py-3 text-xs text-muted-foreground border-b border-border">{inputRequest.hint}</div>
      )}

      {!inputRequest && currentResult.header}

      {!inputRequest && (
        <ItemList
          items={items}
          selectedIndex={selectedIndex}
          onSelectIndex={setSelectedIndex}
          onSelectItem={(item) => item.onSelect()}
          isLoading={currentResult.isLoading}
          emptyMessage={currentResult.emptyMessage}
        />
      )}

      {!inputRequest && !isTouchInput && (
        <div className="flex items-center justify-between border-t border-border px-4 py-3 text-[0.6875rem] text-muted-foreground">
          <div className="flex gap-4">
            <span>
              <kbd className="kbd-hint">↑↓</kbd> Navigate
            </span>
            <span>
              <kbd className="kbd-hint">↵</kbd> Open
            </span>
            <span>
              <kbd className="kbd-hint">{modKey}↵</kbd> {modEnterHint}
            </span>
            {opensToTheSide && (
              <span>
                <kbd className="kbd-hint">{modKey}⇧↵</kbd> New window
              </span>
            )}
          </div>
          <span>
            <kbd className="kbd-hint">esc</kbd> Close
          </span>
        </div>
      )}

      {showEscapeHint && (
        <div className="absolute -bottom-8 left-0 right-0 text-xs text-muted-foreground/80 text-center animate-in fade-in duration-500">
          Tip: Use <kbd className="px-1 py-0.5 bg-muted rounded-inline text-[0.625rem]">Ctrl+[</kbd> or click outside to
          close
        </div>
      )}
    </>
  )
}
