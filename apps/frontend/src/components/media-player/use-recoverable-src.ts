import { useEffect, useRef, useState } from "react"

interface Resume {
  time: number
  play: boolean
}

/** A signed URL lives 15 minutes, so an error this soon after a fresh one is the file's own. */
const REFRESH_COOLDOWN_MS = 60_000

/**
 * A presigned media URL expires mid-playback: the next range request (a seek outside the buffer) gets a 403 and
 * the element errors. When it errors after it had loaded, swap in a fresh URL and resume where it was. An error
 * soon after a refresh surfaces as a failure, so an unplayable file costs at most one refresh.
 */
export function useRecoverableSrc(src: string, refreshSrc: (() => Promise<string>) | undefined) {
  const [current, setCurrent] = useState({ prop: src, active: src })
  const [recovering, setRecovering] = useState(false)
  const loadedRef = useRef(false)
  const refreshedAtRef = useRef<number | null>(null)
  const resumeRef = useRef<Resume | null>(null)
  // The src a pending refresh is for; cleared on unmount so a late answer is dropped.
  const liveSrcRef = useRef<string | null>(src)

  if (current.prop !== src) {
    setCurrent({ prop: src, active: src })
    setRecovering(false)
  }

  useEffect(() => {
    liveSrcRef.current = src
    loadedRef.current = false
    refreshedAtRef.current = null
    resumeRef.current = null
    return () => {
      liveSrcRef.current = null
    }
  }, [src])

  const onLoadedMetadata = (media: HTMLMediaElement) => {
    loadedRef.current = true
    const resume = resumeRef.current
    resumeRef.current = null
    if (!resume) return
    setRecovering(false)
    media.currentTime = resume.time
    if (resume.play) media.play().catch(() => {})
  }

  const onError = (media: HTMLMediaElement) => {
    const justRefreshed = refreshedAtRef.current !== null && Date.now() - refreshedAtRef.current < REFRESH_COOLDOWN_MS
    if (!refreshSrc || justRefreshed || !(loadedRef.current || media.currentTime > 0)) {
      setRecovering(false)
      return
    }
    refreshedAtRef.current = Date.now()
    loadedRef.current = false
    const resume = { time: media.currentTime, play: !media.paused }
    const forSrc = src
    setRecovering(true)
    refreshSrc().then(
      (fresh) => {
        if (liveSrcRef.current !== forSrc) return
        resumeRef.current = resume
        setCurrent({ prop: forSrc, active: fresh })
      },
      () => {
        if (liveSrcRef.current === forSrc) setRecovering(false)
      }
    )
  }

  return { src: current.active, recovering, onLoadedMetadata, onError }
}
