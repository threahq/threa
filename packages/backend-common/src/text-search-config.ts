import { detectAll } from "tinyld"

const SEARCH_CONFIG_BY_LANGUAGE: ReadonlyMap<string, string> = new Map([
  ["ar", "arabic"],
  ["hy", "armenian"],
  ["da", "danish"],
  ["nl", "dutch"],
  ["en", "english"],
  ["fi", "finnish"],
  ["fr", "french"],
  ["de", "german"],
  ["el", "greek"],
  ["hi", "hindi"],
  ["hu", "hungarian"],
  ["id", "indonesian"],
  ["ga", "irish"],
  ["it", "italian"],
  ["lt", "lithuanian"],
  ["no", "norwegian"],
  ["pt", "portuguese"],
  ["ro", "romanian"],
  ["ru", "russian"],
  ["sr", "serbian"],
  ["es", "spanish"],
  ["sv", "swedish"],
  ["ta", "tamil"],
  ["tr", "turkish"],
  ["yi", "yiddish"],
])

export const DEFAULT_SEARCH_CONFIG = "english"

export const SEARCH_TEXT_CONFIGS: readonly string[] = [...SEARCH_CONFIG_BY_LANGUAGE.values()]

const MIN_DETECTION_ACCURACY = 0.5

export function detectSearchConfig(text: string): string {
  const best = detectAll(text)[0]
  if (!best || best.accuracy < MIN_DETECTION_ACCURACY) return DEFAULT_SEARCH_CONFIG
  return SEARCH_CONFIG_BY_LANGUAGE.get(best.lang) ?? DEFAULT_SEARCH_CONFIG
}

export type TsqueryParser = "websearch_to_tsquery" | "plainto_tsquery"

export function tsqueryAcrossConfigsSql(parser: TsqueryParser, query: string): { text: string; values: unknown[] } {
  const perConfig = SEARCH_TEXT_CONFIGS.map((config) => `${parser}('${config}', $1)`).join(" || ")
  return { text: `(${perConfig})`, values: [query] }
}
