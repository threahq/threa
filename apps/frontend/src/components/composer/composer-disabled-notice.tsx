export const CONVERSATION_ARCHIVED_REASON = "This conversation has been archived. It can be read but not extended."
export const CONVERSATION_ROOT_ARCHIVED_REASON =
  "The stream this conversation belongs to has been archived. It can be read but not extended."

export function conversationArchivedReason(archived: {
  ownArchived: boolean
  ancestorArchived: boolean
}): string | undefined {
  if (archived.ownArchived) return CONVERSATION_ARCHIVED_REASON
  if (archived.ancestorArchived) return CONVERSATION_ROOT_ARCHIVED_REASON
  return undefined
}

export function ComposerDisabledNotice({ reason }: { reason: string }) {
  return (
    <div className="flex items-center justify-center py-3 px-4 rounded-md bg-muted/50">
      <p className="text-sm text-muted-foreground text-center">{reason}</p>
    </div>
  )
}
