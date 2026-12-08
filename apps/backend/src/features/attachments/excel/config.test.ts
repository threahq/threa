import { describe, test, expect } from "bun:test"
import { isExcelAttachment } from "./config"

describe("isExcelAttachment", () => {
  test("should return true for .xlsx with octet-stream", () => {
    expect(isExcelAttachment("application/octet-stream", "report.xlsx")).toBe(true)
  })

  test("should return false for octet-stream with non-Excel extension", () => {
    expect(isExcelAttachment("application/octet-stream", "file.doc")).toBe(false)
  })
})
