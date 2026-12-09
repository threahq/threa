import {
  DEFAULT_DESCRIPTION_COLLAPSE_THRESHOLD,
  type AuthorType,
  type DescriptionSetEventPayload,
  type StreamEvent,
} from "@threahq/types"
import { cn } from "@/lib/utils"
import { useActors } from "@/hooks"
import { useUserProfile } from "@/components/user-profile"
import { MarkdownContent } from "@/components/ui/markdown-content"
import { triggerStyles, chipBase } from "@/lib/markdown/chip-styles"
import { CollapsibleBody } from "@/lib/markdown/collapsible-body"
import { MarkdownBlockProvider } from "@/lib/markdown/markdown-block-context"

interface DescriptionSetEventProps {
  event: StreamEvent
  workspaceId: string
}

const CHIP_STYLE_BY_ACTOR: Record<AuthorType, string> = {
  user: triggerStyles.user,
  persona: triggerStyles.persona,
  bot: triggerStyles.bot,
  system: triggerStyles.channel,
}

function DescriptionActor({
  actorName,
  actorId,
  actorType,
}: {
  actorName: string
  actorId: string | null
  actorType: AuthorType | null
}) {
  const { openUserProfile, openBotProfile } = useUserProfile()
  const style = CHIP_STYLE_BY_ACTOR[actorType ?? "user"] ?? triggerStyles.user

  if ((actorType === "user" || actorType === "bot") && actorId) {
    return (
      <button
        type="button"
        onClick={() => (actorType === "bot" ? openBotProfile(actorId) : openUserProfile(actorId))}
        className={cn(chipBase, "cursor-pointer hover:underline", style)}
      >
        {actorName}
      </button>
    )
  }
  return <span className={cn(chipBase, style)}>{actorName}</span>
}

function DescriptionBody({ markdown }: { markdown: string }) {
  return (
    <CollapsibleBody kind="description" content={markdown} threshold={DEFAULT_DESCRIPTION_COLLAPSE_THRESHOLD}>
      <MarkdownContent content={markdown} className="text-sm leading-relaxed" />
    </CollapsibleBody>
  )
}

export function DescriptionSetEvent({ event, workspaceId }: DescriptionSetEventProps) {
  const { getActorName } = useActors(workspaceId)
  const actorName = getActorName(event.actorId, event.actorType)
  const markdown = (event.payload as DescriptionSetEventPayload | undefined)?.descriptionMarkdown ?? null

  const actor = <DescriptionActor actorName={actorName} actorId={event.actorId} actorType={event.actorType} />

  if (!markdown) {
    return (
      <div className="py-2 px-timeline-gutter text-center">
        <p className="text-sm text-muted-foreground">{actor} cleared the description</p>
      </div>
    )
  }

  return (
    <div className="py-2 px-timeline-gutter">
      <p className="text-center text-sm text-muted-foreground">{actor} set the description</p>
      <div className="mx-auto mt-1.5 max-w-2xl border-l-2 border-border pl-3.5">
        <MarkdownBlockProvider messageId={event.id}>
          <DescriptionBody markdown={markdown} />
        </MarkdownBlockProvider>
      </div>
    </div>
  )
}
