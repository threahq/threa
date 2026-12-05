import { useEffect, useRef, useState } from "react"

interface Resume {
  time: number
  play: boolean
}

/**
 * A presigned media URL expires mid-playback: the next range request (a seek outside the buffer) gets a 403 and
 * the element errors. When it errors after it had loaded, swap in one fresh URL and resume where it was. An error
 * before the fresh URL loads surfaces as a failure, so an unplayable file costs at most one refresh.
 */
export function useRecoverableSrc(src: string, refreshSrc: (() => Promise<string>) | undefined) {
  const [current, setCurrent] = useState({ prop: src, active: src })
  const [recovering, setRecovering] = useState(false)
  const loadedRef = useRef(false)
  const refreshedRef = useRef(false)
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
    refreshedRef.current = false
    resumeRef.current = null
    return () => {
      liveSrcRef.current = null
    }
  }, [src])

  const onLoadedMetadata = (media: HTMLMediaElement) => {
    loadedRef.current = true
    refreshedRef.current = false
    const resume = resumeRef.current
    resumeRef.current = null
    if (!resume) return
    setRecovering(false)
    media.currentTime = resume.time
    if (resume.play) media.play().catch(() => {})
  }

  const onError = (media: HTMLMediaElement) => {
    if (!refreshSrc || refreshedRef.current || !(loadedRef.current || media.currentTime > 0)) {
      setRecovering(false)
      return
    }
    refreshedRef.current = true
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
