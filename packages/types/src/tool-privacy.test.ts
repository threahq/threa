import { describe, test, expect } from "bun:test"
import { isToolAllowedByPolicy, isToolCategoryAllowed } from "./tool-privacy"

describe("isToolCategoryAllowed", () => {
  test("messaging is always allowed, even under an empty policy", () => {
    expect(isToolCategoryAllowed([], "messaging")).toBe(true)
    expect(isToolCategoryAllowed(["workspace"], "messaging")).toBe(true)
  })

  test("an explicit policy allows only its listed categories", () => {
    expect(isToolCategoryAllowed(["web"], "web")).toBe(true)
    expect(isToolCategoryAllowed(["web"], "workspace")).toBe(false)
    expect(isToolCategoryAllowed([], "web")).toBe(false)
  })
})

describe("isToolAllowedByPolicy", () => {
  test("send_message survives the strictest policy; web tools do not", () => {
    expect(isToolAllowedByPolicy([], "send_message")).toBe(true)
    expect(isToolAllowedByPolicy([], "web_search")).toBe(false)
    expect(isToolAllowedByPolicy([], "general_research")).toBe(false)
  })

  test("a github-only policy does NOT grant raw web (the asymmetry)", () => {
    expect(isToolAllowedByPolicy(["github"], "github_issues")).toBe(true)
    expect(isToolAllowedByPolicy(["github"], "web_search")).toBe(false)
    expect(isToolAllowedByPolicy(["github"], "read_url")).toBe(false)
  })
})
