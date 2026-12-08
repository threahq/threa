import { describe, test, expect } from "bun:test"
import { classifyPage, type ClassificationInput, type TextItemWithPosition } from "./classifier"

describe("PDF Page Classifier", () => {
  describe("text_rich classification", () => {
    test("classifies page with substantial text and no images as text_rich", () => {
      const input: ClassificationInput = {
        rawText: "a".repeat(150), // More than 100 chars
        imageCount: 0,
        hasTables: false,
        isMultiColumn: false,
      }

      const result = classifyPage(input)
      expect(result.classification).toBe("text_rich")
    })
  })

  describe("scanned classification", () => {
    test("classifies page with minimal text and images as scanned", () => {
      const input: ClassificationInput = {
        rawText: "a".repeat(30), // Less than 50 chars
        imageCount: 1, // Has images
        hasTables: false,
        isMultiColumn: false,
      }

      const result = classifyPage(input)
      expect(result.classification).toBe("scanned")
    })
  })

  describe("empty classification", () => {
    test("classifies page with no text and no images as empty", () => {
      const input: ClassificationInput = {
        rawText: "",
        imageCount: 0,
        hasTables: false,
        isMultiColumn: false,
      }

      const result = classifyPage(input)
      expect(result.classification).toBe("empty")
    })
  })

  describe("complex_layout classification", () => {
    test("classifies page with tables as complex_layout", () => {
      const input: ClassificationInput = {
        rawText: "a".repeat(150),
        imageCount: 0,
        hasTables: true,
        isMultiColumn: false,
      }

      const result = classifyPage(input)
      expect(result.classification).toBe("complex_layout")
    })
  })

  describe("mixed classification", () => {
    test("classifies page with substantial text and images as mixed", () => {
      const input: ClassificationInput = {
        rawText: "a".repeat(150), // More than 100 chars (text_rich threshold)
        imageCount: 2,
        hasTables: false,
        isMultiColumn: false,
      }

      const result = classifyPage(input)
      expect(result.classification).toBe("mixed")
    })
  })

  describe("auto-detection of tables", () => {
    test("detects tables from pipe characters in text", () => {
      const input: ClassificationInput = {
        rawText: `
| Header 1 | Header 2 | Header 3 |
|----------|----------|----------|
| Cell 1   | Cell 2   | Cell 3   |
| Cell 4   | Cell 5   | Cell 6   |
`.repeat(5), // Ensure we have enough text
        imageCount: 0,
        // hasTables not provided - should be auto-detected
      }

      const result = classifyPage(input)
      expect(result.classification).toBe("complex_layout")
    })
  })

  describe("auto-detection of multi-column layout", () => {
    test("detects multi-column layout from text positions", () => {
      // Simulate a two-column layout
      const textItems: TextItemWithPosition[] = []

      // Left column (x ~ 50)
      for (let i = 0; i < 15; i++) {
        textItems.push({
          str: `Left column line ${i}`,
          x: 50 + Math.random() * 5, // Small variation around x=50
          y: 700 - i * 20,
          width: 150,
          height: 12,
        })
      }

      // Right column (x ~ 300) - gap of 250
      for (let i = 0; i < 15; i++) {
        textItems.push({
          str: `Right column line ${i}`,
          x: 300 + Math.random() * 5, // Small variation around x=300
          y: 700 - i * 20,
          width: 150,
          height: 12,
        })
      }

      const input: ClassificationInput = {
        rawText: textItems.map((t) => t.str).join(" "),
        imageCount: 0,
        textItems,
      }

      const result = classifyPage(input)
      expect(result.classification).toBe("complex_layout")
    })
  })

  describe("explicit vs auto-detected flags", () => {
    test("explicit hasTables=false overrides auto-detection", () => {
      const input: ClassificationInput = {
        rawText: `| A | B | C |\n| 1 | 2 | 3 |\n| 4 | 5 | 6 |` + "a".repeat(100),
        imageCount: 0,
        hasTables: false, // Explicitly set to false
        isMultiColumn: false,
      }

      const result = classifyPage(input)
      expect(result.classification).toBe("text_rich")
    })
  })
})
