import { useMemo, type ReactNode } from "react"
import { useParams } from "react-router-dom"
import { useCachedStreamBootstrap } from "@/hooks/use-cached-stream-bootstrap"
import { useWorkspaceMetadata } from "@/stores/workspace-store"
import { CommandListProvider } from "@/lib/markdown/command-list-context"

interface WorkspaceCommandListProviderProps {
  workspaceId: string
  children: ReactNode
}

/**
 * Provides the registered slash commands for rendering, so "/foo" in message
 * text is only styled as a command chip when `foo` is a real command, and a
 * command's own flags (`/model`) render as its arguments.
 */
export function WorkspaceCommandListProvider({ workspaceId, children }: WorkspaceCommandListProviderProps) {
  const metadata = useWorkspaceMetadata(workspaceId)
  const { streamId } = useParams<{ streamId: string }>()
  const streamCommands = useCachedStreamBootstrap(workspaceId, streamId, (bootstrap) => bootstrap.commands)

  const commands = useMemo(() => streamCommands ?? metadata?.commands ?? [], [metadata?.commands, streamCommands])

  return <CommandListProvider commands={commands}>{children}</CommandListProvider>
}
