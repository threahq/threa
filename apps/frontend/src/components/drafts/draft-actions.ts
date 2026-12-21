import { OpenInAppIcon, Trash2 } from "@/components/icons"
import { type ActionDefinition, copyContentActions, filterVisibleActions } from "@/components/actions/action-model"
import type { DraftPreviewStatus } from "@/lib/drafts/decryption"

export interface DraftActionContext {
  contentMarkdown: string
  contentStatus: DraftPreviewStatus
  href?: string
  isStashed: boolean
  onDelete: () => void
}

export type DraftAction = ActionDefinition<DraftActionContext>

function copyUnavailable(ctx: DraftActionContext): boolean {
  return ctx.contentStatus !== "ready" || ctx.contentMarkdown.trim() === ""
}

export const draftActions: DraftAction[] = [
  {
    id: "open-draft",
    label: (ctx) => (ctx.isStashed ? "Restore draft" : "Open draft"),
    icon: OpenInAppIcon,
    when: (ctx) => !!ctx.href,
    getHref: (ctx) => ctx.href,
  },
  ...copyContentActions<DraftActionContext>({
    getMarkdown: (ctx) => ctx.contentMarkdown,
    disabled: copyUnavailable,
    separatorBefore: true,
  }),
  {
    id: "delete-draft",
    label: "Delete draft",
    icon: Trash2,
    separatorBefore: true,
    variant: "destructive",
    when: () => true,
    action: (ctx) => ctx.onDelete(),
  },
]

export function getVisibleDraftActions(context: DraftActionContext): DraftAction[] {
  return filterVisibleActions(draftActions, context)
}
