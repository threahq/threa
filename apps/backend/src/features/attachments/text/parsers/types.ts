import type {
  TextFormat,
  TextSection,
  MarkdownStructure,
  JsonStructure,
  CsvStructure,
  CodeStructure,
} from "@threahq/types"

export interface ParseResult {
  format: TextFormat
  sections: TextSection[]
  structure: MarkdownStructure | JsonStructure | CsvStructure | CodeStructure | null
  previewContent: string
  totalLines: number
}

export interface TextParser {
  parse(content: string, filename: string): ParseResult
}
