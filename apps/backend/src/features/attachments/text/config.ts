import { z } from "zod"
import { TEXT_FORMATS } from "@threahq/types"

export const TEXT_SUMMARY_MODEL_ID = "openrouter:openai/gpt-6-luna"

export const TEXT_SUMMARY_TEMPERATURE = 0.3

export const TEXT_SIZE_THRESHOLDS = {
  smallBytes: 8 * 1024,
  mediumBytes: 32 * 1024,
} as const

export const BINARY_DETECTION = {
  checkSize: 8 * 1024,
  nullByteThreshold: 0.01,
} as const

export const EXTENSION_FORMAT_MAP: Record<string, (typeof TEXT_FORMATS)[number]> = {
  ".md": "markdown",
  ".markdown": "markdown",
  ".mdx": "markdown",
  ".json": "json",
  ".jsonl": "json",
  ".json5": "json",
  ".yaml": "yaml",
  ".yml": "yaml",
  ".csv": "csv",
  ".tsv": "csv",
  ".js": "code",
  ".mjs": "code",
  ".cjs": "code",
  ".jsx": "code",
  ".ts": "code",
  ".tsx": "code",
  ".mts": "code",
  ".cts": "code",
  ".py": "code",
  ".pyi": "code",
  ".pyx": "code",
  ".go": "code",
  ".rs": "code",
  ".java": "code",
  ".kt": "code",
  ".kts": "code",
  ".c": "code",
  ".h": "code",
  ".cpp": "code",
  ".hpp": "code",
  ".cc": "code",
  ".cxx": "code",
  ".cs": "code",
  ".rb": "code",
  ".rake": "code",
  ".php": "code",
  ".swift": "code",
  ".sh": "code",
  ".bash": "code",
  ".zsh": "code",
  ".sql": "code",
  ".r": "code",
  ".scala": "code",
  ".clj": "code",
  ".ex": "code",
  ".exs": "code",
  ".erl": "code",
  ".hrl": "code",
  ".hs": "code",
  ".ml": "code",
  ".mli": "code",
  ".fs": "code",
  ".fsx": "code",
  ".lua": "code",
  ".pl": "code",
  ".pm": "code",
  ".vim": "code",
  ".el": "code",
  ".lisp": "code",
  ".scm": "code",
  ".rkt": "code",
}

export const EXTENSION_LANGUAGE_MAP: Record<string, string> = {
  ".js": "javascript",
  ".mjs": "javascript",
  ".cjs": "javascript",
  ".jsx": "javascript",
  ".ts": "typescript",
  ".tsx": "typescript",
  ".mts": "typescript",
  ".cts": "typescript",
  ".py": "python",
  ".pyi": "python",
  ".pyx": "cython",
  ".go": "go",
  ".rs": "rust",
  ".java": "java",
  ".kt": "kotlin",
  ".kts": "kotlin",
  ".c": "c",
  ".h": "c",
  ".cpp": "cpp",
  ".hpp": "cpp",
  ".cc": "cpp",
  ".cxx": "cpp",
  ".cs": "csharp",
  ".rb": "ruby",
  ".rake": "ruby",
  ".php": "php",
  ".swift": "swift",
  ".sh": "bash",
  ".bash": "bash",
  ".zsh": "zsh",
  ".sql": "sql",
  ".r": "r",
  ".scala": "scala",
  ".clj": "clojure",
  ".ex": "elixir",
  ".exs": "elixir",
  ".erl": "erlang",
  ".hrl": "erlang",
  ".hs": "haskell",
  ".ml": "ocaml",
  ".mli": "ocaml",
  ".fs": "fsharp",
  ".fsx": "fsharp",
  ".lua": "lua",
  ".pl": "perl",
  ".pm": "perl",
  ".vim": "vim",
  ".el": "elisp",
  ".lisp": "lisp",
  ".scm": "scheme",
  ".rkt": "racket",
}

export function getFileExtension(filename: string): string | null {
  const lastDot = filename.lastIndexOf(".")
  if (lastDot === -1 || lastDot === filename.length - 1) {
    return null
  }
  return filename.slice(lastDot).toLowerCase()
}

export const textSummarySchema = z.object({
  summary: z.string().describe("2-3 sentence summary of the file content"),
  keyTopics: z.array(z.string()).describe("Main topics or concepts covered"),
})

export const TEXT_SUMMARY_SYSTEM_PROMPT = `You are a document summarization specialist. Analyze the provided text content and create a structured summary.

Guidelines:
- Write a 2-3 sentence summary capturing the main purpose and content
- List key topics or concepts covered
- Be factual and concise
- Focus on information that would help someone understand what the file contains without reading it`

export const TEXT_SUMMARY_USER_PROMPT = `Summarize this text file. The file is named "{filename}" and contains {totalLines} lines.

Content preview (first section):
{contentPreview}`
