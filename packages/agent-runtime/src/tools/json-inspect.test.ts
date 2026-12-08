import { describe, it, expect } from "bun:test"
import { applySelect, describeShape, structuralPreview } from "./json-inspect"

describe("json-inspect", () => {
  describe("describeShape", () => {
    it("collapses arrays to a length + inline element shape", () => {
      const value = {
        data: {
          items: [
            { id: "a", name: "Apple", price: 1 },
            { id: "b", name: "Banana", price: 2 },
          ],
          total: 2,
          nextCursor: null,
        },
      }
      expect(describeShape(value)).toEqual({
        data: {
          items: "array[2] of {id:string, name:string, price:number}",
          total: "number",
          nextCursor: "null",
        },
      })
    })
  })

  describe("structuralPreview", () => {
    it("samples long arrays and reports how many were dropped", () => {
      const value = Array.from({ length: 1043 }, (_, i) => ({ id: i }))
      const preview = structuralPreview(value) as unknown[]
      expect(preview.length).toBe(4) // 3 samples + summary marker
      expect(preview[3]).toBe("…(1040 more items)")
      expect(preview[0]).toEqual({ id: 0 })
    })

    it("truncates long strings but keeps the total length", () => {
      const value = { blob: "x".repeat(5000) }
      const preview = structuralPreview(value) as { blob: string }
      expect(preview.blob).toContain("…(5000 chars total)")
      expect(preview.blob.length).toBeLessThan(5000)
    })
  })

  describe("applySelect", () => {
    const doc = {
      data: {
        items: [
          { id: "a", name: "Apple", tags: ["fruit", "red"] },
          { id: "b", name: "Banana", tags: ["fruit", "yellow"] },
          { id: "c", name: "Cherry", tags: ["fruit", "red"] },
        ],
        total: 3,
      },
      "weird key": 42,
    }

    it("resolves a dotted key path", () => {
      expect(applySelect(doc, ".data.total")).toEqual({ value: 3 })
    })

    it("slices arrays", () => {
      const r = applySelect(doc, ".data.items[0:2]") as { value: unknown[] }
      expect(r.value).toHaveLength(2)
      expect((r.value[0] as { id: string }).id).toBe("a")
    })

    it("maps a field over a wildcard", () => {
      expect(applySelect(doc, ".data.items[*].name")).toEqual({ value: ["Apple", "Banana", "Cherry"] })
    })

    it("null-fills wildcard elements missing a field but keeps the ones present", () => {
      const heterogeneous = { users: [{ email: "a@x.com" }, { name: "no email" }, { email: "c@x.com" }] }
      expect(applySelect(heterogeneous, ".users[*].email")).toEqual({ value: ["a@x.com", null, "c@x.com"] })
    })

    it("errors with available keys on a missing key", () => {
      const r = applySelect(doc, ".data.missing") as { error: string }
      expect(r.error).toContain("'missing' not found")
      expect(r.error).toContain("items")
      expect(r.error).toContain("total")
    })

    it("errors on a malformed selector", () => {
      expect(applySelect(doc, "")).toHaveProperty("error")
      expect(applySelect(doc, ".data.items[")).toHaveProperty("error")
    })
  })
})
