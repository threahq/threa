import { createHighlighter, type HighlighterGeneric, type ThemedToken } from "shiki"
import { CODE_LANGUAGE_PRELOAD_IDS, PLAINTEXT_LANGUAGE_ID, normalizeCodeLanguage } from "@threahq/types"

const PRELOAD_LANGS = CODE_LANGUAGE_PRELOAD_IDS

const THEMES = ["github-light", "github-dark"] as const

type Theme = (typeof THEMES)[number]

let highlighter: HighlighterGeneric<string, Theme> | null = null
let initPromise: Promise<HighlighterGeneric<string, Theme>> | null = null

const THEME_OPTIONS = {
  themes: { light: "github-light", dark: "github-dark" } as Record<"light" | "dark", Theme>,
  defaultColor: false as const,
}

function supplyResponseBytesForShikiWasm() {
  Response.prototype.bytes ??= async function (this: Response) {
    return new Uint8Array(await this.arrayBuffer())
  }
}

function initHighlighter(): Promise<HighlighterGeneric<string, Theme>> {
  if (highlighter) return Promise.resolve(highlighter)
  if (initPromise) return initPromise
  supplyResponseBytesForShikiWasm()
  initPromise = createHighlighter({
    langs: [...PRELOAD_LANGS],
    themes: [...THEMES],
  })
    .then((hl) => {
      highlighter = hl as HighlighterGeneric<string, Theme>
      return highlighter
    })
    .catch((err) => {
      initPromise = null
      throw err
    })
  return initPromise
}

export function tryHighlightSync(code: string, lang: string): string | null {
  const hl = highlighter
  if (!hl) return null
  const normalized = normalizeCodeLanguage(lang)
  try {
    return hl.codeToHtml(code, { lang: normalized, ...THEME_OPTIONS })
  } catch {
    return null
  }
}

export function tryTokenizeSync(code: string, lang: string): ThemedToken[][] | null {
  const hl = highlighter
  if (!hl) return null
  try {
    return hl.codeToTokens(code, { lang: normalizeCodeLanguage(lang), ...THEME_OPTIONS }).tokens
  } catch {
    return null
  }
}

async function ensureLanguage(hl: HighlighterGeneric<string, Theme>, lang: string): Promise<boolean> {
  if (hl.getLoadedLanguages().includes(lang)) return true
  try {
    await hl.loadLanguage(lang)
    return true
  } catch {
    return false
  }
}

export async function loadCodeLanguage(lang: string): Promise<boolean> {
  const hl = await initHighlighter().catch(() => null)
  return hl !== null && (await ensureLanguage(hl, normalizeCodeLanguage(lang)))
}

export async function ensureHighlight(code: string, lang: string): Promise<string | null> {
  const hl = await initHighlighter().catch(() => null)
  if (!hl) return null
  const normalized = normalizeCodeLanguage(lang)
  if (await ensureLanguage(hl, normalized)) {
    try {
      return hl.codeToHtml(code, { lang: normalized, ...THEME_OPTIONS })
    } catch {}
  }
  try {
    return hl.codeToHtml(code, { lang: PLAINTEXT_LANGUAGE_ID, ...THEME_OPTIONS })
  } catch {
    return null
  }
}
