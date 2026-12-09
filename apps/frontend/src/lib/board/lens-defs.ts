import type { LucideIcon } from "lucide-react"
import { LayoutGrid, User } from "lucide-react"
import { type BoardLens } from "@threahq/types"

export interface BoardLensDef {
  value: BoardLens
  label: string
  description: string
  icon: LucideIcon
}

export const BOARD_LENS_DEFS: Record<BoardLens, BoardLensDef> = {
  all: { value: "all", label: "All", description: "Everything, newest activity first.", icon: LayoutGrid },
  mine: {
    value: "mine",
    label: "Mine",
    description: "Conversations you're in or mentioned in.",
    icon: User,
  },
}
