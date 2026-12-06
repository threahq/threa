import { useSyncExternalStore } from "react"
import { emojiArtStem } from "@threahq/types"
import { EMOJI_SHEET_CELL, EMOJI_SHEET_TILE, emojiSheets } from "virtual:emoji-sheets"

export type EmojiSheetStatus = "loading" | "ready" | "failed"

export interface EmojiTile {
  sheet: number
  column: number
  row: number
}

const tiles = new Map<string, EmojiTile>()
emojiSheets.forEach(({ stems, columns }, sheet) => {
  stems.split(",").forEach((stem, index) => {
    tiles.set(stem, { sheet, column: index % columns, row: Math.floor(index / columns) })
  })
})

/** Where a standard emoji's art sits in the sheets, or null when it has none and is drawn as its character. */
export function emojiTile(glyph: string): EmojiTile | null {
  return tiles.get(emojiArtStem(glyph)) ?? null
}

/** The class that draws from the tile's sheet (`index.css`). */
export function emojiSheetClass(tile: EmojiTile): string {
  return `emoji-sheet-${tile.sheet}`
}

let status: EmojiSheetStatus = "loading"
let loading: Promise<void> | null = null
const listeners = new Set<() => void>()
// A sheet whose image is dropped may be discarded by the browser and decoded again on the next paint.
const decodedSheets: HTMLImageElement[] = []

function setStatus(next: EmojiSheetStatus): void {
  if (status === next) return
  status = next
  for (const listener of listeners) listener()
}

export function getEmojiSheetStatus(): EmojiSheetStatus {
  return status
}

export function subscribeEmojiSheets(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function useEmojiSheetStatus(): EmojiSheetStatus {
  return useSyncExternalStore(subscribeEmojiSheets, getEmojiSheetStatus)
}

async function decodeSheet(url: string): Promise<void> {
  const image = new Image()
  image.src = url
  decodedSheets.push(image)
  try {
    await image.decode()
  } catch (error) {
    console.error(`[emoji] sheet ${url} failed to load; emoji are drawn as characters this session`, error)
    throw error
  }
}

/**
 * One rule per sheet, and one element that always matches it. A browser keeps its loaded images apart for pages a
 * service worker controls, so an emoji first drawn after a worker takes the page over would fetch and decode its
 * sheet again, blank until it had. The rule owns the image it loaded at start, and the element keeps that image in
 * use, so every later emoji draws from it.
 */
function installSheetStyles(): void {
  const cell = EMOJI_SHEET_CELL / EMOJI_SHEET_TILE
  const gutter = (EMOJI_SHEET_CELL - EMOJI_SHEET_TILE) / 2 / EMOJI_SHEET_TILE
  const style = document.createElement("style")
  style.textContent =
    `:root{--emoji-cell:${cell};--emoji-gutter:${gutter}}` +
    emojiSheets
      .map(
        ({ url, columns, rows }, sheet) =>
          `.emoji-sheet-${sheet}{--emoji-columns:${columns};--emoji-rows:${rows};background-image:url("${url}")}`
      )
      .join("")
  document.head.append(style)
  emojiSheets.forEach((_, sheet) => {
    const anchor = document.createElement("div")
    anchor.className = `emoji-sheet-${sheet}`
    anchor.setAttribute("aria-hidden", "true")
    anchor.style.cssText = "position:fixed;width:1px;height:1px;visibility:hidden;pointer-events:none"
    document.body.append(anchor)
  })
}

// The workspace waits for the sheets, so a download that stalls must not hold it for good.
const SHEET_DEADLINE_MS = 30_000

/**
 * Decodes every sheet before anything draws from it: an image that has only loaded still paints text without its
 * emoji for a while in Firefox. Settles once per session, so emoji never switch between art and characters: a sheet
 * that arrives after the deadline is kept for the next visit, not drawn in this one.
 */
export function loadEmojiSheets(): Promise<void> {
  if (loading) return loading
  installSheetStyles()
  let deadline: ReturnType<typeof setTimeout> | undefined
  let expire: () => void
  const expired = new Promise<never>((_, reject) => {
    expire = () => {
      console.error(
        `[emoji] sheets not ready after ${SHEET_DEADLINE_MS / 1000} s; emoji are drawn as characters this session`
      )
      reject(new Error("emoji sheet deadline"))
    }
  })
  // A tab in the background may not decode an image until it is shown, so only time spent visible counts.
  const countWhileVisible = () => {
    clearTimeout(deadline)
    if (document.visibilityState === "visible") deadline = setTimeout(expire, SHEET_DEADLINE_MS)
  }
  document.addEventListener("visibilitychange", countWhileVisible)
  countWhileVisible()
  loading = Promise.race([Promise.all(emojiSheets.map(({ url }) => decodeSheet(url))), expired])
    .then(
      () => setStatus("ready"),
      () => setStatus("failed")
    )
    .finally(() => {
      clearTimeout(deadline)
      document.removeEventListener("visibilitychange", countWhileVisible)
    })
  return loading
}

/** @internal Test-only: settle the sheets without loading them, or forget a load so it runs again. */
export function setEmojiSheetStatusForTests(next: EmojiSheetStatus): void {
  loading = null
  decodedSheets.length = 0
  setStatus(next)
}
