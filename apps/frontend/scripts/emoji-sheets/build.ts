import { execFileSync } from "node:child_process"
import { createHash } from "node:crypto"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"

const NOTO_REPO = "https://github.com/googlefonts/noto-emoji.git"
const NOTO_COMMIT = "e20cbc2bbec1926686be9f9bee7d1d2cfa1fea0e"
const PNG_DIR = "2D/png/128"
const FLAG_DIR = "third_party/region-flags/waved-svg"
const FLAG_SVG_DENSITY = 300
const SVG_ONLY_FLAG = /^(1f1(e[6-9a-f]|f[0-9a-f])_1f1(e[6-9a-f]|f[0-9a-f])|1f3f4(_e00[2-7][0-9a-f])+_e007f)$/
const SKIN_TONE = /(^|_)1f3f[b-f](_|$)/
const WEBP = { quality: 80, alphaQuality: 100, effort: 6 }

export const TILE = 64
export const CELL = 68
const GUTTER = (CELL - TILE) / 2

const here = path.dirname(fileURLToPath(import.meta.url))
// Written by `apps/backend/scripts/build-emoji-data.ts`, from the same Unicode listing as the emoji catalogue.
const stemsPath = path.join(here, "stems.json")

export const EMOJI_SHEET_NAMES = ["base", "toned"] as const
export type EmojiSheetName = (typeof EMOJI_SHEET_NAMES)[number]
export interface EmojiSheetLayout {
  name: EmojiSheetName
  stems: string[]
  columns: number
}

export function emojiSheetLayout(): EmojiSheetLayout[] {
  const stems: string[] = JSON.parse(readFileSync(stemsPath, "utf8"))
  const sheet = (name: EmojiSheetName, set: string[]) => ({
    name,
    stems: set,
    columns: Math.ceil(Math.sqrt(set.length)),
  })
  const toned = stems.filter((stem) => SKIN_TONE.test(stem))
  const base = stems.filter((stem) => !SKIN_TONE.test(stem))
  return [sheet("base", base), sheet("toned", toned)]
}

export function emojiSheetKey(): string {
  return createHash("sha256")
    .update(readFileSync(fileURLToPath(import.meta.url)))
    .update(readFileSync(stemsPath))
    .digest("hex")
    .slice(0, 16)
}

function cacheRoot(): string {
  return process.env.THREA_EMOJI_SHEET_CACHE || path.join(homedir(), ".cache", "threa", "emoji-sheets")
}

function sheetFile(dir: string, name: EmojiSheetName): string {
  return path.join(dir, `${name}.webp`)
}

function fetchNotoArt(dir: string): void {
  const git = (...args: string[]) => execFileSync("git", args, { cwd: dir, stdio: ["ignore", "ignore", "inherit"] })
  git("init", "--quiet")
  git("remote", "add", "origin", NOTO_REPO)
  git("sparse-checkout", "set", PNG_DIR, FLAG_DIR)
  git("fetch", "--quiet", "--depth", "1", "--filter=blob:none", "origin", NOTO_COMMIT)
  git("checkout", "--quiet", "FETCH_HEAD")
}

function sourcePath(checkout: string, stem: string): string {
  const file = SVG_ONLY_FLAG.test(stem) ? `${FLAG_DIR}/emoji_u${stem}.svg` : `${PNG_DIR}/emoji_u${stem}.png`
  const full = path.join(checkout, file)
  if (!existsSync(full)) throw new Error(`Noto art at ${NOTO_COMMIT} has no ${file} for emoji stem ${stem}`)
  return full
}

async function buildSheet(checkout: string, { stems, columns }: EmojiSheetLayout): Promise<Buffer> {
  const { default: sharp } = await import("sharp")
  const transparent = { r: 0, g: 0, b: 0, alpha: 0 }
  const tiles = await Promise.all(
    stems.map((stem) => {
      const file = sourcePath(checkout, stem)
      const input = file.endsWith(".svg") ? sharp(file, { density: FLAG_SVG_DENSITY }) : sharp(file)
      return input.resize(TILE, TILE, { fit: "contain", background: transparent }).png().toBuffer()
    })
  )
  const rows = Math.ceil(stems.length / columns)
  return sharp({ create: { width: columns * CELL, height: rows * CELL, channels: 4, background: transparent } })
    .composite(
      tiles.map((input, index) => ({
        input,
        left: (index % columns) * CELL + GUTTER,
        top: Math.floor(index / columns) * CELL + GUTTER,
      }))
    )
    .webp(WEBP)
    .toBuffer()
}

export async function ensureEmojiSheets(): Promise<Record<EmojiSheetName, string>> {
  const root = cacheRoot()
  const dir = path.join(root, emojiSheetKey())
  const files = { base: sheetFile(dir, "base"), toned: sheetFile(dir, "toned") }
  if (existsSync(files.base) && existsSync(files.toned)) return files

  mkdirSync(root, { recursive: true })
  const checkout = mkdtempSync(path.join(root, ".noto-"))
  const staging = mkdtempSync(path.join(root, ".build-"))
  try {
    fetchNotoArt(checkout)
    for (const layout of emojiSheetLayout()) {
      writeFileSync(sheetFile(staging, layout.name), await buildSheet(checkout, layout))
    }
    try {
      renameSync(staging, dir)
    } catch (error) {
      if (!(existsSync(files.base) && existsSync(files.toned))) throw error
    }
  } finally {
    rmSync(checkout, { recursive: true, force: true })
    rmSync(staging, { recursive: true, force: true })
  }
  return files
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const files = await ensureEmojiSheets()
  for (const file of Object.values(files)) console.log(`${file} ${statSync(file).size} bytes`)
}
