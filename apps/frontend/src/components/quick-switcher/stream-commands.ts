import {
  Archive,
  Check,
  FileCodeCorner,
  FilePlus,
  AgendaIcon,
  MessageSquareDashed,
  Paperclip,
  SettingsIcon,
  Tag,
  Trash2,
  Users,
} from "@/components/icons"
import { queueSnippetRequest } from "@/stores/snippet-request-store"
import type { Command } from "./commands"

const createSnippetCommand: Command = {
  id: "stream-create-snippet",
  label: "Create snippet",
  icon: FileCodeCorner,
  keywords: ["snippet", "code", "paste", "attach", "text", "file", "current stream"],
  action: ({ workspaceId, currentStreamId, closeDialog }) => {
    if (!currentStreamId) return
    closeDialog()
    queueSnippetRequest(workspaceId, currentStreamId)
  },
}

export const streamCommands: Command[] = [
  {
    id: "stream-settle",
    label: "Settle",
    icon: Check,
    keywords: ["inbox", "clear", "done", "dismiss", "read", "current stream"],
    action: ({ currentStreamId, settleStream }) => {
      if (!currentStreamId || !settleStream) return
      settleStream(currentStreamId)
    },
  },
  createSnippetCommand,
  {
    id: "stream-new-doc",
    label: "New doc",
    icon: FilePlus,
    keywords: ["doc", "document", "create", "write", "page", "current stream"],
    action: ({ createDoc, closeDialog }) => {
      if (!createDoc) return
      closeDialog()
      void createDoc()
    },
  },
  {
    id: "stream-open-aside",
    label: "Open an aside here",
    icon: MessageSquareDashed,
    keywords: ["ariadne", "think", "draft", "private", "side", "current stream"],
    action: ({ currentStreamId, openAside, closeDialog }) => {
      if (!currentStreamId || !openAside) return
      closeDialog()
      void openAside(currentStreamId).catch(() => {})
    },
  },
  {
    id: "stream-settings",
    label: "Open stream settings",
    icon: SettingsIcon,
    keywords: ["configure", "rename", "notifications", "preferences", "current stream"],
    action: ({ currentStreamId, openStreamSettings }) => {
      if (!currentStreamId) return
      openStreamSettings(currentStreamId)
    },
  },
  {
    id: "stream-members",
    label: "Members of this stream",
    icon: Users,
    keywords: ["people", "users", "bots", "add", "invite", "remove", "current stream"],
    action: ({ currentStreamId, openStreamMembers }) => {
      if (!currentStreamId || !openStreamMembers) return
      openStreamMembers(currentStreamId)
    },
  },
  {
    id: "stream-files",
    label: "Browse files in this stream",
    icon: Paperclip,
    keywords: ["attachments", "uploads", "media", "explorer", "current stream"],
    action: ({ currentStreamId, openExplorer, closeDialog }) => {
      if (!currentStreamId) return
      closeDialog()
      openExplorer({ streamIds: [currentStreamId] })
    },
  },
  {
    id: "stream-agenda",
    label: "Agent agenda in this stream",
    icon: AgendaIcon,
    keywords: ["follow-up", "follow ups", "delegation", "delegated", "agent", "current stream"],
    action: ({ currentStreamId, openOutcomes, closeDialog }) => {
      if (!currentStreamId) return
      closeDialog()
      openOutcomes({ streamIds: [currentStreamId] })
    },
  },
  {
    id: "stream-labels",
    label: "Labels…",
    icon: Tag,
    keywords: ["tag", "categorize", "organize", "current stream"],
    action: ({ currentStreamId, openLabelPicker }) => {
      if (!currentStreamId) return
      openLabelPicker(currentStreamId)
    },
  },
  {
    id: "stream-archive",
    label: "Archive this stream",
    icon: Archive,
    keywords: ["hide", "remove", "close", "current stream"],
    action: ({ currentStreamId, requestArchiveStream }) => {
      if (!currentStreamId) return
      requestArchiveStream(currentStreamId)
    },
  },
  {
    id: "stream-unarchive",
    label: "Unarchive this stream",
    icon: Archive,
    keywords: ["restore", "archive", "current stream"],
    action: ({ currentStreamId, unarchiveStream }) => {
      if (!currentStreamId) return
      void unarchiveStream(currentStreamId)
    },
  },
]

export const draftStreamCommands: Command[] = [
  createSnippetCommand,
  {
    id: "stream-delete-draft",
    label: "Delete this draft",
    icon: Trash2,
    keywords: ["remove", "discard", "trash", "current stream"],
    action: ({ currentStreamId, requestArchiveStream }) => {
      if (!currentStreamId) return
      requestArchiveStream(currentStreamId)
    },
  },
]
