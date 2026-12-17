import { useEffect, useRef } from "react"
import { useNavigate, useParams } from "react-router-dom"
import { toast } from "sonner"
import { useAuth } from "@/auth"
import { ShareAccountChangedError, saveShareToNewMessage } from "@/lib/share-to-new-message"
import { clearShareStash, readShareStash, readShareStashFiles } from "@/lib/share-target-storage"
import { ShareLoading } from "./share-target"

async function receiveShare(workspaceId: string, owner: string | null): Promise<string> {
  const newMessagePath = `/w/${workspaceId}/new`
  const shareRead = await readShareStash(owner)
  if (shareRead.kind === "unclaimed") {
    toast.error(
      "The shared content was not saved. Threa could not tell which signed-in account it was meant for. Share it again while online."
    )
    return newMessagePath
  }
  if (shareRead.kind === "none") return newMessagePath

  const { title, text, url, hasFiles } = shareRead.meta
  try {
    const files = hasFiles ? await readShareStashFiles(owner) : []
    if (hasFiles && files.length === 0) toast.error("Couldn't read the shared files. Attach them from the composer.")
    const { failedFiles } = await saveShareToNewMessage(workspaceId, { title, text, url, files })
    if (failedFiles.length > 0) toast.error(`Couldn't attach ${failedFiles.join(", ")}. Attach it from the composer.`)
  } catch (err) {
    if (err instanceof ShareAccountChangedError) {
      console.error("Shared content stayed with the account it was shared to", err)
      toast.error("What you shared stayed with the account it was shared to.")
      return "/"
    }
    console.error("Failed to put shared content into New message", err)
    toast.error("Couldn't add what you shared. Please share it again.")
    return newMessagePath
  }
  await clearShareStash(owner)
  return newMessagePath
}

export function ShareReceivePage() {
  const { workspaceId } = useParams<{ workspaceId: string }>()
  const navigate = useNavigate()
  const { activeWorkosUserId } = useAuth()
  const started = useRef(false)
  const mounted = useRef(false)

  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])

  useEffect(() => {
    if (started.current || !workspaceId) return
    started.current = true
    void receiveShare(workspaceId, activeWorkosUserId).then((path) => {
      if (mounted.current) navigate(path, { replace: true })
    })
  }, [workspaceId, activeWorkosUserId, navigate])

  return <ShareLoading />
}
