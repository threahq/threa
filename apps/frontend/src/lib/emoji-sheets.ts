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

export function emojiTile(glyph: string): EmojiTile | null {
  return tiles.get(emojiArtStem(glyph)) ?? null
}

export function emojiSheetClass(tile: EmojiTile): string {
  return `emoji-sheet-${tile.sheet}`
}

let status: EmojiSheetStatus = "loading"
let loading: Promise<void> | null = null
const listeners = new Set<() => void>()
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

const SHEET_DEADLINE_MS = 30_000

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

export function setEmojiSheetStatusForTests(next: EmojiSheetStatus): void {
  loading = null
  decodedSheets.length = 0
  setStatus(next)
}
