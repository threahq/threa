import type { PdfPageClassification } from "@threahq/types"
import { PdfPageClassifications } from "@threahq/types"
import { PDF_TEXT_THRESHOLDS } from "./config"

export interface TextItemWithPosition {
  str: string
  x: number
  y: number
  width: number
  height: number
}

export interface ClassificationInput {
  rawText: string | null
  imageCount: number
  hasTables?: boolean
  isMultiColumn?: boolean
  textItems?: TextItemWithPosition[]
}

export interface ClassificationResult {
  classification: PdfPageClassification
  confidence: number
}

export function classifyPage(input: ClassificationInput): ClassificationResult {
  const { rawText, imageCount, textItems } = input
  const textLength = rawText?.length ?? 0

  const hasTables = input.hasTables ?? detectTables(rawText, textItems)
  const isMultiColumn = input.isMultiColumn ?? detectMultiColumn(textItems)

  if (textLength < 10 && imageCount === 0) {
    return { classification: PdfPageClassifications.EMPTY, confidence: 0.95 }
  }

  if (textLength < PDF_TEXT_THRESHOLDS.scanned && imageCount > 0) {
    return { classification: PdfPageClassifications.SCANNED, confidence: 0.85 }
  }

  if (hasTables || isMultiColumn) {
    return { classification: PdfPageClassifications.COMPLEX_LAYOUT, confidence: 0.8 }
  }

  if (textLength >= PDF_TEXT_THRESHOLDS.textRich && imageCount > 0) {
    return { classification: PdfPageClassifications.MIXED, confidence: 0.75 }
  }

  if (textLength >= PDF_TEXT_THRESHOLDS.textRich) {
    return { classification: PdfPageClassifications.TEXT_RICH, confidence: 0.9 }
  }

  if (imageCount > 0) {
    return { classification: PdfPageClassifications.SCANNED, confidence: 0.6 }
  }

  return { classification: PdfPageClassifications.EMPTY, confidence: 0.5 }
}

function detectTables(rawText: string | null, textItems?: TextItemWithPosition[]): boolean {
  if (!rawText) return false

  const lines = rawText.split("\n")
  const pipeLines = lines.filter((line) => {
    const pipeCount = (line.match(/\|/g) || []).length
    return pipeCount >= 2
  })
  if (pipeLines.length >= 2) {
    return true
  }

  const tabLines = lines.filter((line) => {
    const tabCount = (line.match(/\t/g) || []).length
    return tabCount >= 2
  })
  if (tabLines.length >= 2) {
    return true
  }

  if (textItems && textItems.length >= 10) {
    if (hasGridPattern(textItems)) {
      return true
    }
  }

  return false
}

function detectMultiColumn(textItems?: TextItemWithPosition[]): boolean {
  if (!textItems || textItems.length < 20) {
    return false
  }

  const xPositions = textItems.map((item) => Math.round(item.x / 10) * 10)

  const xCounts = new Map<number, number>()
  for (const x of xPositions) {
    xCounts.set(x, (xCounts.get(x) || 0) + 1)
  }

  const dominantXPositions = Array.from(xCounts.entries())
    .filter(([_, count]) => count >= 5)
    .map(([x, _]) => x)
    .sort((a, b) => a - b)

  if (dominantXPositions.length < 2) {
    return false
  }

  const MIN_COLUMN_GAP = 50
  for (let i = 1; i < dominantXPositions.length; i++) {
    const gap = dominantXPositions[i] - dominantXPositions[i - 1]
    if (gap >= MIN_COLUMN_GAP) {
      return true
    }
  }

  return false
}

function hasGridPattern(textItems: TextItemWithPosition[]): boolean {
  const roundedItems = textItems.map((item) => ({
    x: Math.round(item.x / 5) * 5,
    y: Math.round(item.y / 5) * 5,
  }))

  const rows = new Map<number, number[]>()
  for (const item of roundedItems) {
    if (!rows.has(item.y)) {
      rows.set(item.y, [])
    }
    rows.get(item.y)!.push(item.x)
  }

  let alignedRows = 0
  const rowsArray = Array.from(rows.values())

  for (const xPositions of rowsArray) {
    const uniqueX = new Set(xPositions)
    if (uniqueX.size >= 3) {
      alignedRows++
    }
  }

  return alignedRows >= 3
}
