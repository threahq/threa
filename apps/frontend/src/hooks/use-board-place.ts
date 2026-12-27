import { useLayoutEffect, useRef, useState, type RefObject } from "react"
import { saveBoardPlace, type BoardPlace } from "@/lib/board/place-storage"

const SAVE_AFTER_MS = 250
const USE_EVENTS = ["pointerdown", "touchstart", "wheel", "keydown"] as const

const lastUsedBy = new Map<string, symbol>()

interface KeepBoardPlaceOptions {
  workspaceId: string
  view: string
  active: boolean
  scrollerRef: RefObject<HTMLElement | null>
  read: () => BoardPlace | null
}

export function useKeepBoardPlace({ workspaceId, view, active, scrollerRef, read }: KeepBoardPlaceOptions): void {
  const [self] = useState(() => Symbol("board feed"))
  const readRef = useRef(read)
  const noteRef = useRef<() => void>(undefined)

  useLayoutEffect(() => () => noteRef.current?.(), [])

  useLayoutEffect(() => {
    const scroller = scrollerRef.current
    if (!active || !scroller) return
    const claim = `${workspaceId}/${view}`
    let place: BoardPlace | null = null
    let timer: ReturnType<typeof setTimeout> | undefined
    const save = () => {
      clearTimeout(timer)
      timer = undefined
      if (place && lastUsedBy.get(claim) === self) saveBoardPlace(workspaceId, view, place)
    }
    const saveNow = () => {
      place = readRef.current() ?? place
      save()
    }
    const note = () => {
      place = readRef.current() ?? place
      clearTimeout(timer)
      timer = setTimeout(saveNow, SAVE_AFTER_MS)
    }
    const use = () => {
      lastUsedBy.set(claim, self)
    }
    const onVisibilityChange = () => {
      if (document.visibilityState === "hidden") saveNow()
    }
    use()
    noteRef.current = note
    scroller.addEventListener("scroll", note, { passive: true })
    for (const event of USE_EVENTS) scroller.addEventListener(event, use, { passive: true })
    window.addEventListener("pagehide", saveNow)
    document.addEventListener("visibilitychange", onVisibilityChange)
    return () => {
      if (timer !== undefined) save()
      noteRef.current = undefined
      scroller.removeEventListener("scroll", note)
      for (const event of USE_EVENTS) scroller.removeEventListener(event, use)
      window.removeEventListener("pagehide", saveNow)
      document.removeEventListener("visibilitychange", onVisibilityChange)
    }
  }, [workspaceId, view, active, scrollerRef, self])

  useLayoutEffect(() => {
    readRef.current = read
    noteRef.current?.()
  }, [read, active, view])
}
