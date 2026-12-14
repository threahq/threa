import type { NavigateFunction } from "react-router-dom"
import {
  Bell,
  Bookmark,
  Brain,
  CalendarClock,
  Compass,
  CopyX,
  FileText,
  Hash,
  LayoutGrid,
  ListTodo,
  ListChecks,
  ListX,
  Paperclip,
  PenSquare,
  Search,
  FileEdit,
  FilePlus,
  Lock,
  Settings,
  StickyNote,
  Tag,
  UserPlus,
  X,
} from "lucide-react"
import { toast } from "sonner"
import { SETTINGS_TABS, StreamTypes, type SettingsTab, type StreamType } from "@threahq/types"
import { STREAM_ICONS } from "@/lib/streams"
import { SETTINGS_GROUP_LABELS, SETTINGS_PAGE_CONFIG } from "@/components/settings/settings-registry"
import type { ExplorerFilters } from "@/components/attachment-explorer"
import type { OutcomesFilters } from "@/components/agent-outcomes"
import type { StreamSettingsTab } from "@/contexts/settings-context"
import type { NewMessageOpenOptions } from "@/components/composer/new-message-composer"

export interface InputRequest {
  icon: React.ComponentType<{ className?: string }>
  placeholder: string
  hint: string
  onSubmit: (value: string) => Promise<void>
}

export interface CommandContext {
  workspaceId: string
  navigate: NavigateFunction
  closeDialog: () => void
  createDraftScratchpad: (companionMode: "on" | "off") => Promise<string>
  createEncryptedScratchpad: (withAriadne: boolean) => Promise<string>
  openCreateChannel: () => void
  openNewMessage: (options?: NewMessageOpenOptions) => void
  setMode?: (mode: "stream" | "command") => void
  openSearch: () => void
  requestInput: (request: InputRequest) => void
  openSettings: (tab?: SettingsTab, setting?: string) => void
  openExplorer: (overrides?: Partial<ExplorerFilters>) => void
  openOutcomes: (overrides?: Partial<OutcomesFilters>) => void
  currentStreamId?: string | null
  currentStreamName?: string | null
  currentStreamType?: StreamType
  currentStreamArchived?: boolean
  openStreamSettings: (streamId: string | null, tab?: StreamSettingsTab, setting?: string) => void
  openStreamMembers?: (streamId: string) => void
  requestArchiveStream: (streamId: string) => void
  unarchiveStream: (streamId: string) => Promise<void>
  openLabelPicker: (streamId: string) => void
  createSavedTodo: (title: string) => Promise<void>
  createDoc?: () => Promise<unknown>
  createTopLevelDoc?: () => Promise<unknown>
  openAside?: (streamId: string) => Promise<void>
  settleStream?: (streamId: string) => void
  closePane?: () => void
  closeOtherPanes?: () => void
  closeAllPanes?: () => void
}

export interface Command {
  id: string
  label: string
  icon: React.ComponentType<{ className?: string }>
  keywords?: string[]
  path?: string
  action: (context: CommandContext) => void | Promise<void>
}

function page(path: string): Pick<Command, "path" | "action"> {
  return {
    path,
    action: ({ workspaceId, navigate, closeDialog }) => {
      closeDialog()
      navigate(`/w/${workspaceId}${path}`)
    },
  }
}

export const commands: Command[] = [
  {
    id: "new-post",
    label: "New Message",
    icon: PenSquare,
    keywords: ["compose", "write", "message", "board", "post", "topic"],
    action: ({ closeDialog, openNewMessage }) => {
      closeDialog()
      openNewMessage({ type: "topic" })
    },
  },
  {
    id: "new-scratchpad",
    label: "New Scratchpad",
    icon: FileText,
    keywords: ["create", "note", "draft"],
    action: async ({ workspaceId, navigate, closeDialog, createDraftScratchpad }) => {
      try {
        const draftId = await createDraftScratchpad("on")
        closeDialog()
        navigate(`/w/${workspaceId}/s/${draftId}`)
      } catch (error) {
        console.error("Failed to create scratchpad:", error)
        toast.error("Failed to create scratchpad")
      }
    },
  },
  {
    id: "new-quick-note",
    label: "New Quick Note",
    icon: StickyNote,
    keywords: [
      "scratchpad",
      "plain",
      "pure",
      "dump",
      "link",
      "links",
      "bookmark",
      "no companion",
      "no ai",
      "silent",
      "quiet",
      "note",
      "capture",
    ],
    action: async ({ workspaceId, navigate, closeDialog, createDraftScratchpad }) => {
      try {
        const draftId = await createDraftScratchpad("off")
        closeDialog()
        navigate(`/w/${workspaceId}/s/${draftId}`)
      } catch (error) {
        console.error("Failed to create quick note:", error)
        toast.error("Failed to create quick note")
      }
    },
  },
  {
    id: "new-encrypted-scratchpad",
    label: "New Encrypted Scratchpad",
    icon: Lock,
    keywords: ["create", "encrypted", "e2e", "private", "secret", "secure", "ariadne", "ai"],
    action: async ({ workspaceId, navigate, closeDialog, createEncryptedScratchpad }) => {
      try {
        const streamId = await createEncryptedScratchpad(true)
        closeDialog()
        navigate(`/w/${workspaceId}/s/${streamId}`)
      } catch (error) {
        const message = error instanceof Error ? error.message : "Failed to create encrypted scratchpad"
        toast.error(message)
      }
    },
  },
  {
    id: "new-encrypted-quick-note",
    label: "New Encrypted Quick Note",
    icon: Lock,
    keywords: ["create", "encrypted", "e2e", "private", "secret", "secure", "no ai", "no companion", "quiet", "silent"],
    action: async ({ workspaceId, navigate, closeDialog, createEncryptedScratchpad }) => {
      try {
        const streamId = await createEncryptedScratchpad(false)
        closeDialog()
        navigate(`/w/${workspaceId}/s/${streamId}`)
      } catch (error) {
        const message = error instanceof Error ? error.message : "Failed to create encrypted quick note"
        toast.error(message)
      }
    },
  },
  {
    id: "add-todo",
    label: "Add To-do",
    icon: ListTodo,
    keywords: ["todo", "task", "saved", "remember", "capture", "quick add", "later"],
    action: ({ requestInput, createSavedTodo, closeDialog }) => {
      requestInput({
        icon: ListTodo,
        placeholder: "What needs doing?",
        hint: "Press Enter to add this to-do to Saved",
        onSubmit: async (value) => {
          const title = value.trim()
          if (!title) return
          try {
            await createSavedTodo(title)
            closeDialog()
          } catch (error) {
            console.error("Failed to add to-do:", error)
            toast.error("Could not add to-do")
          }
        },
      })
    },
  },
  {
    id: "new-channel",
    label: "New Channel",
    icon: Hash,
    keywords: ["create", "add"],
    action: ({ closeDialog, openCreateChannel }) => {
      closeDialog()
      openCreateChannel()
    },
  },
  {
    id: "new-doc",
    label: "New Doc",
    icon: FilePlus,
    keywords: ["create", "add", "document", "write", "page"],
    action: ({ closeDialog, createTopLevelDoc }) => {
      if (!createTopLevelDoc) return
      closeDialog()
      void createTopLevelDoc()
    },
  },
  {
    id: "search",
    label: "Search messages",
    icon: Search,
    keywords: ["find", "query"],
    action: ({ closeDialog, openSearch }) => {
      closeDialog()
      openSearch()
    },
  },
  {
    id: "view-board",
    label: "View Board",
    icon: LayoutGrid,
    keywords: ["board", "posts", "topics", "conversations", "overview"],
    ...page("/board"),
  },
  {
    id: "view-drafts",
    label: "View Drafts",
    icon: FileEdit,
    keywords: ["draft", "unsent", "pending"],
    ...page("/drafts"),
  },
  {
    id: "view-saved",
    label: "View Saved",
    icon: Bookmark,
    keywords: ["bookmark", "bookmarks", "starred", "later", "read later"],
    ...page("/saved"),
  },
  {
    id: "browse-streams",
    label: "Browse Streams",
    icon: Compass,
    keywords: ["channels", "join", "explore", "directory", "archived", "threads"],
    ...page("/streams"),
  },
  {
    id: "browse-files",
    label: "Browse files",
    icon: Paperclip,
    keywords: ["attachments", "uploads", "media", "files", "explorer"],
    path: "/files",
    action: ({ closeDialog, openExplorer }) => {
      closeDialog()
      openExplorer({ streamIds: [] })
    },
  },
  {
    id: "browse-docs",
    label: "Browse docs",
    icon: STREAM_ICONS[StreamTypes.DOC],
    keywords: ["docs", "documents", "pages", "notes"],
    ...page("/docs"),
  },
  {
    id: "view-agenda",
    label: "View Agent Agenda",
    icon: ListChecks,
    keywords: ["follow-up", "follow ups", "delegation", "delegated", "agent", "tasks", "agenda", "outcomes"],
    path: "/agenda",
    action: ({ closeDialog, openOutcomes }) => {
      closeDialog()
      openOutcomes({ streamIds: [] })
    },
  },
  {
    id: "view-scheduled",
    label: "View Scheduled",
    icon: CalendarClock,
    keywords: ["schedule", "later", "send later", "queued", "upcoming"],
    ...page("/scheduled"),
  },
  {
    id: "open-memory",
    label: "Open Memory",
    icon: Brain,
    keywords: ["knowledge", "memo", "memos", "workspace memory"],
    ...page("/memory"),
  },
  {
    id: "view-labels",
    label: "View Labels",
    icon: Tag,
    keywords: ["tag", "tags", "categories", "organize"],
    ...page("/labels"),
  },
  {
    id: "view-activity",
    label: "View Activity",
    icon: Bell,
    keywords: ["notifications", "feed", "mentions", "updates", "inbox"],
    ...page("/activity"),
  },
  {
    id: "open-settings",
    label: "Open settings",
    icon: Settings,
    keywords: ["preferences", "config", "options", "theme", "appearance"],
    action: ({ closeDialog, openSettings }) => {
      closeDialog()
      openSettings()
    },
  },
  ...SETTINGS_TABS.map((tab): Command => {
    const config = SETTINGS_PAGE_CONFIG[tab]
    return {
      id: `settings-${tab}`,
      label: `Settings: ${config.label}`,
      icon: config.icon,
      keywords: ["preferences", SETTINGS_GROUP_LABELS[config.group].toLowerCase(), ...config.keywords],
      action: ({ closeDialog, openSettings }) => {
        closeDialog()
        openSettings(tab)
      },
    }
  }),
  {
    id: "invite-people",
    label: "Invite people",
    icon: UserPlus,
    keywords: ["invitation", "add member", "teammate", "team", "share workspace"],
    action: ({ closeDialog, openSettings }) => {
      closeDialog()
      openSettings("members", "invites")
    },
  },
]

export const paneCommands: Command[] = [
  {
    id: "pane-close",
    label: "Close pane",
    icon: X,
    keywords: ["panel", "tab", "split"],
    action: ({ closePane }) => closePane?.(),
  },
  {
    id: "pane-close-others",
    label: "Close other panes",
    icon: CopyX,
    keywords: ["panels", "tabs", "split", "only"],
    action: ({ closeOtherPanes }) => closeOtherPanes?.(),
  },
  {
    id: "pane-close-all",
    label: "Close all panes",
    icon: ListX,
    keywords: ["panels", "tabs", "split"],
    action: ({ closeAllPanes }) => closeAllPanes?.(),
  },
]
