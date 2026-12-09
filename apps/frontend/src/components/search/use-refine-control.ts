import { useCallback, useRef, useState } from "react"
import type { SearchRefinement } from "@threahq/types"
import { boundRefines } from "@/lib/search-query-parser"

interface UseRefineControlOptions {
  refines: SearchRefinement[]
  onChange: (refines: SearchRefinement[]) => void
}

export interface RefineControl {
  isOpen: boolean
  editingIndex: number | null
  initialValue: string
  triggerRef: React.RefObject<HTMLButtonElement | null>
  toggle: () => void
  edit: (index: number) => void
  commit: (text: string) => void
  append: (refine: SearchRefinement) => void
  close: () => void
}

export function useRefineControl({ refines, onChange }: UseRefineControlOptions): RefineControl {
  const [editingIndex, setEditingIndex] = useState<number | null>(null)
  const [isOpen, setIsOpen] = useState(false)
  const triggerRef = useRef<HTMLButtonElement>(null)

  const close = useCallback(() => {
    setIsOpen(false)
    setEditingIndex(null)
    triggerRef.current?.focus()
  }, [])

  const toggle = useCallback(() => {
    setIsOpen((prev) => !prev)
    setEditingIndex(null)
  }, [])

  const edit = useCallback((index: number) => {
    setEditingIndex(index)
    setIsOpen(true)
  }, [])

  const commit = useCallback(
    (text: string) => {
      const replacing = editingIndex !== null && editingIndex < refines.length
      const next = replacing ? refines.map((refine, i) => (i === editingIndex ? text : refine)) : [...refines, text]
      onChange(boundRefines(next))
      close()
    },
    [editingIndex, refines, onChange, close]
  )

  const append = useCallback(
    (refine: SearchRefinement) => {
      onChange(boundRefines([...refines, refine]))
    },
    [refines, onChange]
  )

  return {
    isOpen,
    editingIndex,
    initialValue: proseAt(refines, editingIndex),
    triggerRef,
    toggle,
    edit,
    commit,
    append,
    close,
  }
}

function proseAt(refines: SearchRefinement[], index: number | null): string {
  if (index === null) return ""
  const refine = refines[index]
  return typeof refine === "string" ? refine : ""
}
