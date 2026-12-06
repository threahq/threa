import { readFileSync } from "node:fs"
import type { Plugin } from "vite"
import {
  CELL,
  EMOJI_SHEET_NAMES,
  TILE,
  emojiSheetKey,
  emojiSheetLayout,
  ensureEmojiSheets,
  type EmojiSheetName,
} from "./build"

const VIRTUAL_ID = "virtual:emoji-sheets"
const RESOLVED_ID = `\0${VIRTUAL_ID}`
const DEV_PREFIX = "/@emoji-sheets/"
const EMITTED_SHEET = new RegExp(`(^|/)emoji-(${EMOJI_SHEET_NAMES.join("|")})-[^/]+\\.webp$`)

function isSheetName(name: string | undefined): name is EmojiSheetName {
  return EMOJI_SHEET_NAMES.some((sheet) => sheet === name)
}

function moduleSource(urls: Record<EmojiSheetName, string>): string {
  const sheets = emojiSheetLayout().map(
    ({ name, stems, columns }) =>
      `{ url: ${urls[name]}, columns: ${columns}, rows: ${Math.ceil(stems.length / columns)}, stems: ${JSON.stringify(stems.join(","))} }`
  )
  return [
    `export const EMOJI_SHEET_TILE = ${TILE}`,
    `export const EMOJI_SHEET_CELL = ${CELL}`,
    `export const emojiSheets = [${sheets.join(", ")}]`,
  ].join("\n")
}

export function emojiSheetsPlugin(): Plugin {
  let command: "build" | "serve" = "serve"
  let base = "/"
  let files: Promise<Record<EmojiSheetName, string>> | undefined
  const sheetFiles = () =>
    (files ??= ensureEmojiSheets().catch((error) => {
      files = undefined
      throw error
    }))

  return {
    name: "emoji-sheets",
    configResolved(config) {
      command = config.command
      base = config.base
    },
    resolveId(id) {
      return id === VIRTUAL_ID ? RESOLVED_ID : null
    },
    async load(id) {
      if (id !== RESOLVED_ID) return null
      if (process.env.VITEST) {
        return moduleSource({ base: JSON.stringify("/emoji-base.webp"), toned: JSON.stringify("/emoji-toned.webp") })
      }
      const paths = await sheetFiles()
      if (command === "build") {
        const url = (name: EmojiSheetName) => {
          const ref = this.emitFile({ type: "asset", name: `emoji-${name}.webp`, source: readFileSync(paths[name]) })
          return `import.meta.ROLLUP_FILE_URL_${ref}`
        }
        return moduleSource({ base: url("base"), toned: url("toned") })
      }
      const key = emojiSheetKey()
      return moduleSource({
        base: JSON.stringify(`${DEV_PREFIX}${key}/base.webp`),
        toned: JSON.stringify(`${DEV_PREFIX}${key}/toned.webp`),
      })
    },
    // The sheets start downloading with the document instead of after the entry bundle has run.
    transformIndexHtml: {
      order: "post",
      handler(_html, context) {
        if (process.env.VITEST) return []
        const hrefs = context.bundle
          ? Object.values(context.bundle)
              .filter((file) => file.type === "asset" && EMITTED_SHEET.test(file.fileName))
              .map((file) => `${base}${file.fileName}`)
          : EMOJI_SHEET_NAMES.map((name) => `${DEV_PREFIX}${emojiSheetKey()}/${name}.webp`)
        return hrefs.map((href) => ({
          tag: "link",
          attrs: { rel: "preload", as: "image", type: "image/webp", href },
          injectTo: "head",
        }))
      },
    },
    configureServer(server) {
      if (process.env.VITEST) return
      server.middlewares.use(async (req, res, next) => {
        if (!req.url?.startsWith(DEV_PREFIX)) return next()
        const [key, file] = req.url.slice(DEV_PREFIX.length).split("/")
        const name = file?.replace(/\.webp$/, "")
        if (key !== emojiSheetKey() || !isSheetName(name)) return next()
        try {
          const paths = await sheetFiles()
          res.setHeader("Content-Type", "image/webp")
          res.setHeader("Cache-Control", "public, max-age=31536000, immutable")
          res.end(readFileSync(paths[name]))
        } catch (error) {
          next(error)
        }
      })
    },
  }
}
