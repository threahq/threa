import { describe, test, expect } from "bun:test"
import { generateSlug, generateUniqueSlug } from "@threahq/backend-common"

describe("Slug Generation", () => {
  describe("generateSlug", () => {
    test("should convert to lowercase and hyphenate", () => {
      expect(generateSlug("My Workspace")).toBe("my-workspace")
      expect(generateSlug("UPPERCASE")).toBe("uppercase")
      expect(generateSlug("MixedCase")).toBe("mixedcase")
    })

    test("should truncate to 50 characters", () => {
      const longName = "a".repeat(100)
      const slug = generateSlug(longName)
      expect(slug.length).toBe(50)
      expect(slug).toBe("a".repeat(50))
    })

    test("should transliterate accented Latin characters", () => {
      expect(generateSlug("café")).toBe("cafe")
      expect(generateSlug("Strömsö")).toBe("stroemsoe")
      expect(generateSlug("Ärligt Talat")).toBe("aerligt-talat")
      expect(generateSlug("Müller")).toBe("mueller")
      expect(generateSlug("naïve résumé")).toBe("naive-resume")
    })

    test("should transliterate CJK to pinyin", () => {
      expect(generateSlug("日本語")).toBe("ri-ben-yu")
    })
  })

  describe("generateUniqueSlug", () => {
    test("should return base slug when no collision", async () => {
      const checkExists = async () => false
      const slug = await generateUniqueSlug("My Workspace", checkExists)
      expect(slug).toBe("my-workspace")
    })

    test("should increment suffix until unique", async () => {
      const existingSlugs = new Set(["my-workspace", "my-workspace-1", "my-workspace-2"])
      const checkExists = async (slug: string) => existingSlugs.has(slug)
      const slug = await generateUniqueSlug("My Workspace", checkExists)
      expect(slug).toBe("my-workspace-3")
    })

    test("should default to 'workspace' for empty base slug", async () => {
      const checkExists = async () => false
      const slug = await generateUniqueSlug("", checkExists)
      expect(slug).toBe("workspace")
    })

    test("should truncate base to leave room for suffix", async () => {
      const longName = "a".repeat(60)
      const existingSlugs = new Set(["a".repeat(50)])
      const checkExists = async (slug: string) => existingSlugs.has(slug)

      const slug = await generateUniqueSlug(longName, checkExists)

      expect(slug).toBe("a".repeat(44) + "-1")
      expect(slug.length).toBeLessThanOrEqual(50)
    })
  })
})
