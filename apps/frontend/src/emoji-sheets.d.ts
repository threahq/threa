declare module "virtual:emoji-sheets" {
  export const EMOJI_SHEET_TILE: number
  export const EMOJI_SHEET_CELL: number
  export const emojiSheets: ReadonlyArray<{ url: string; columns: number; rows: number; stems: string }>
}
