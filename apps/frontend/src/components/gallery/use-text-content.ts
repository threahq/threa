import { useEffect, useState } from "react"
import { fetchAttachmentText } from "@/api/attachment-text"

export interface TextContentState {
  content: string | null
  error: boolean
}

export function useTextContent(url: string | null): TextContentState {
  const [state, setState] = useState<TextContentState>({ content: null, error: false })

  useEffect(() => {
    if (!url) {
      setState({ content: null, error: false })
      return
    }
    let mounted = true
    setState({ content: null, error: false })

    fetchAttachmentText(url)
      .then((text) => {
        if (mounted) setState({ content: text, error: false })
      })
      .catch(() => {
        if (mounted) setState({ content: null, error: true })
      })

    return () => {
      mounted = false
    }
  }, [url])

  return state
}
