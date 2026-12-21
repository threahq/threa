import { useParams } from "react-router-dom"
import { ComposeIcon } from "@/components/icons"
import { PagePaneHeader } from "@/components/panes"
import { NewMessageComposer } from "@/components/composer/new-message-composer"

export function NewMessagePage() {
  const { workspaceId } = useParams<{ workspaceId: string }>()
  if (!workspaceId) return null
  return (
    <div className="flex h-full flex-col">
      <PagePaneHeader
        workspaceId={workspaceId}
        back={{ to: `/w/${workspaceId}`, label: "Back to workspace" }}
        icon={<ComposeIcon className="h-5 w-5 shrink-0 text-muted-foreground" />}
        title="New message"
      />
      <NewMessageComposer workspaceId={workspaceId} />
    </div>
  )
}
