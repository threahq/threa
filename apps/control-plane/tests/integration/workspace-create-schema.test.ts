import { describe, expect, it } from "bun:test"
import { createWorkspaceSchema } from "../../src/features/workspaces/handlers"

describe("createWorkspaceSchema timezone", () => {
  it("rejects a zone the region would reject", () => {
    expect(createWorkspaceSchema.safeParse({ name: "Acme", timezone: "Mars/Olympus" }).success).toBe(false)
    expect(createWorkspaceSchema.safeParse({ name: "Acme", timezone: "UTC+1" }).success).toBe(false)
    expect(createWorkspaceSchema.safeParse({ name: "Acme", timezone: "" }).success).toBe(false)
  })
})
