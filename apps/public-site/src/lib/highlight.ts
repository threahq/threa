import { createHighlighter, type BundledLanguage, type Highlighter, type ThemeRegistration } from "shiki"

export type CodeLang = "bash" | "ts" | "json" | "text"

const SHIKI_LANG: Record<Exclude<CodeLang, "text">, BundledLanguage> = {
  bash: "bash",
  ts: "typescript",
  json: "json",
}

const threaDusk: ThemeRegistration = {
  name: "threa-dusk",
  type: "dark",
  colors: {
    "editor.background": "#0e0f10",
    "editor.foreground": "#e7e8ea",
  },
  settings: [
    { settings: { foreground: "#e7e8ea" } },
    {
      scope: ["comment", "punctuation.definition.comment"],
      settings: { foreground: "#7c7f86" },
    },
    {
      scope: ["string", "string.template", "punctuation.definition.string"],
      settings: { foreground: "#b4b8bf" },
    },
    {
      scope: ["constant.numeric", "constant.language", "constant.other"],
      settings: { foreground: "#d0d3d8" },
    },
    {
      scope: ["keyword", "storage.type", "storage.modifier", "keyword.control"],
      settings: { foreground: "#f6f7f8" },
    },
    {
      scope: ["keyword.operator"],
      settings: { foreground: "#a6a9b0" },
    },
    {
      scope: ["entity.name.function", "support.function", "meta.function-call.generic"],
      settings: { foreground: "#f6f7f8" },
    },
    {
      scope: ["variable", "variable.other", "variable.parameter"],
      settings: { foreground: "#e7e8ea" },
    },
    {
      scope: ["support.type.property-name", "meta.object-literal.key"],
      settings: { foreground: "#f6f7f8" },
    },
    {
      scope: ["punctuation", "meta.brace"],
      settings: { foreground: "#8b8f96" },
    },
  ],
}

const threaDawn: ThemeRegistration = {
  name: "threa-dawn",
  type: "light",
  colors: {
    "editor.background": "#fbfbfc",
    "editor.foreground": "#1e1f21",
  },
  settings: [
    { settings: { foreground: "#1e1f21" } },
    {
      scope: ["comment", "punctuation.definition.comment"],
      settings: { foreground: "#6c6f76" },
    },
    {
      scope: ["string", "string.template", "punctuation.definition.string"],
      settings: { foreground: "#4d5057" },
    },
    {
      scope: ["constant.numeric", "constant.language", "constant.other"],
      settings: { foreground: "#36383d" },
    },
    {
      scope: ["keyword", "storage.type", "storage.modifier", "keyword.control"],
      settings: { foreground: "#0c0d0e" },
    },
    {
      scope: ["keyword.operator"],
      settings: { foreground: "#5a5d63" },
    },
    {
      scope: ["entity.name.function", "support.function", "meta.function-call.generic"],
      settings: { foreground: "#0c0d0e" },
    },
    {
      scope: ["variable", "variable.other", "variable.parameter"],
      settings: { foreground: "#1e1f21" },
    },
    {
      scope: ["support.type.property-name", "meta.object-literal.key"],
      settings: { foreground: "#0c0d0e" },
    },
    {
      scope: ["punctuation", "meta.brace"],
      settings: { foreground: "#73767c" },
    },
  ],
}

const VAR_NAMES = ["baseUrl", "workspaceId", "apiKey"] as const
const sentinel = (name: string) => `__PGVAR_${name}__`

let highlighterPromise: Promise<Highlighter> | null = null
function getHighlighter(): Promise<Highlighter> {
  highlighterPromise ??= createHighlighter({
    themes: [threaDawn, threaDusk],
    langs: Object.values(SHIKI_LANG),
  })
  return highlighterPromise
}

function escapeHtml(s: string): string {
  return s.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
}

export async function highlightCode(code: string, lang: CodeLang): Promise<string> {
  let prepared = code
  for (const name of VAR_NAMES) {
    prepared = prepared.replaceAll(`{{${name}}}`, sentinel(name))
  }

  if (lang === "text") {
    return escapeHtml(prepared).replace(/__PGVAR_(baseUrl|workspaceId|apiKey)__/g, (_, name: string) => {
      return `<span class="pg-var is-unset" data-var="${name}"></span>`
    })
  }

  const hl = await getHighlighter()
  const { tokens } = hl.codeToTokens(prepared, {
    lang: SHIKI_LANG[lang],
    themes: { light: "threa-dawn", dark: "threa-dusk" },
    defaultColor: false,
  })

  const html = tokens
    .map((line) =>
      line
        .map((t) => {
          const style = t.htmlStyle ?? {}
          return `<span style="--shiki-light:${style["--shiki-light"]};--shiki-dark:${style["--shiki-dark"]}">${escapeHtml(t.content).replaceAll("/", "/<wbr>")}</span>`
        })
        .join("")
    )
    .join("\n")

  return html.replace(/__PGVAR_(baseUrl|workspaceId|apiKey)__/g, (_, name: string) => {
    return `<span class="pg-var is-unset" data-var="${name}"></span>`
  })
}
