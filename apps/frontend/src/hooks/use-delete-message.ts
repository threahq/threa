import { useState, useCallback } from "react"
import { toast } from "sonner"
import { useMessageService } from "@/contexts"
import { isPermanentApiError } from "@/api"
import { enqueueOperation } from "@/sync/operation-queue"

export function useDeleteMessage(workspaceId: string): {
  deleteMessage: (messageId: string) => Promise<void>
  isDeleting: boolean
} {
  const messageService = useMessageService()
  const [isDeleting, setIsDeleting] = useState(false)
  const deleteMessage = useCallback(
    async (messageId: string) => {
      setIsDeleting(true)
      try {
        await messageService.delete(workspaceId, messageId)
      } catch (err) {
        if (isPermanentApiError(err)) {
          toast.error("Couldn't delete that message.")
          return
        }
        await enqueueOperation(workspaceId, "delete_message", { messageId })
        toast.info("Delete queued — will complete when back online")
      } finally {
        setIsDeleting(false)
      }
    },
    [messageService, workspaceId]
  )
  return { deleteMessage, isDeleting }
}
