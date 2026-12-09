import { BOARD_LENSES, DEFAULT_BOARD_LENS, type BoardLens } from "./constants"
import type { BoardPost } from "./domain"

export function degradeBoardLens(value: unknown): BoardLens {
  return typeof value === "string" && (BOARD_LENSES as readonly string[]).includes(value)
    ? (value as BoardLens)
    : DEFAULT_BOARD_LENS
}

export function matchesBoardLens(post: BoardPost, lens: BoardLens): boolean {
  switch (lens) {
    case "mine":
      return post.isMine === true
    default:
      return true
  }
}
