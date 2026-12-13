import { MessageSquare } from "lucide-react"
import { Empty, EmptyHeader, EmptyMedia, EmptyTitle, EmptyDescription } from "@/components/ui/empty"
import { useSessionCommandValues } from "@/components/stream-settings/use-session-command-pickers"
import { useActiveBotPresence } from "@/hooks/use-active-bot-presence"
import { useDraftScratchpadsFromStore } from "@/stores/draft-store"

interface DraftEmptyStateProps {
  workspaceId: string
  draftId: string
}

export function DraftEmptyState({ workspaceId, draftId }: DraftEmptyStateProps) {
  const draft = useDraftScratchpadsFromStore(workspaceId).find((candidate) => candidate.id === draftId)
  const agentBotId = draft?.agentBotId ?? null
  const agentBot = useActiveBotPresence(workspaceId, draftId, agentBotId)
  const { model, thinking } = useSessionCommandValues(workspaceId, draftId, {
    isDraft: true,
    agentBotId,
    draftAgentModel: draft?.agentModel ?? null,
  })

  if (!agentBot) {
    return <DraftEmpty title="Start a conversation" description="Type a message below to begin this scratchpad." />
  }

  const modelSuggestion = model?.value ? model.suggestions.find((s) => s.value === model.value) : undefined
  const modelLabel = model?.value ? (modelSuggestion?.label ?? model.value) : null
  const startValues = [modelLabel, thinking?.value].filter(Boolean).join(" · ")

  return <DraftEmpty title={`Talk to ${agentBot.bot.name}`} description={startValues || null} />
}

function DraftEmpty({ title, description }: { title: string; description: string | null }) {
  return (
    <Empty className="h-full border-0">
      <EmptyHeader>
        <EmptyMedia variant="icon">
          <MessageSquare />
        </EmptyMedia>
        <EmptyTitle>{title}</EmptyTitle>
        {description && <EmptyDescription>{description}</EmptyDescription>}
      </EmptyHeader>
    </Empty>
  )
}
