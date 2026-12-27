import { BOARD_LENSES } from "@threahq/types"
import { UNFILTERED_BOARD, boardViewKey } from "@/lib/board/filter-state"
import { createPlaceStore } from "@/lib/place-storage"

const MAX_CARDS = 10
const MAX_UNSEEN = 200

export interface BoardPlaceCard {
  id: string
  placedMs: number
  offsetPx: number
}

export interface BoardPlace {
  cards: BoardPlaceCard[]
  settledMs: number
  unseen: string[]
  unseenDismissed: boolean
}

function parseCard(value: unknown): BoardPlaceCard[] {
  const { id, placedMs, offsetPx } = (value ?? {}) as Partial<BoardPlaceCard>
  if (typeof id !== "string" || !Number.isFinite(placedMs) || !Number.isFinite(offsetPx)) return []
  return [{ id, placedMs: placedMs as number, offsetPx: offsetPx as number }]
}

const places = createPlaceStore<BoardPlace>({
  suffix: "board-places",
  parse: ({ cards, settledMs, unseen, unseenDismissed }) => {
    if (!Array.isArray(cards) || !Array.isArray(unseen) || !Number.isFinite(settledMs)) return null
    const parsed = cards.flatMap(parseCard)
    if (parsed.length === 0) return null
    return {
      cards: parsed,
      settledMs: settledMs as number,
      unseen: unseen.filter((id) => typeof id === "string"),
      unseenDismissed: unseenDismissed === true,
    }
  },
})

export function saveBoardPlace(workspaceId: string, view: string, place: BoardPlace): void {
  places.save(workspaceId, view, {
    ...place,
    cards: place.cards.slice(0, MAX_CARDS),
    unseen: place.unseen.slice(0, MAX_UNSEEN),
  })
}

export const loadBoardPlace = places.load

export function clearUnfilteredBoardPlaces(workspaceId: string): void {
  for (const lens of BOARD_LENSES) {
    for (const showArchived of [false, true]) {
      places.clear(workspaceId, boardViewKey("page", { ...UNFILTERED_BOARD, lens, showArchived }))
    }
  }
}
