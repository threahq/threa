import { beforeAll, describe, expect, test } from "bun:test"
import type { ModelCatalogEntry } from "@threahq/types"
import { TestClient, createWorkspace, joinWorkspace, loginAs, webApi } from "../client"

const testRunId = Math.random().toString(36).substring(7)
const testEmail = (name: string) => `${name}-${testRunId}@test.com`

const PREMIUM = "openrouter:anthropic/claude-opus-5.5"
const LOCKED = "openrouter:anthropic/claude-fable-5.2"
const STANDARD = "openrouter:anthropic/claude-haiku-5.5"

describe("workspace model catalog", () => {
  let owner: TestClient
  let member: TestClient
  let workspaceId: string

  beforeAll(async () => {
    owner = new TestClient()
    member = new TestClient()
    await loginAs(owner, testEmail("models-owner"), "Models Owner")
    workspaceId = (await createWorkspace(owner, `Models WS ${testRunId}`)).id
    await loginAs(member, testEmail("models-member"), "Models Member")
    await joinWorkspace(member, workspaceId, "member")
  })

  async function memberCatalog() {
    const res = await webApi<{ data: ModelCatalogEntry[] }>(member, "GET", workspaceId, "/models")
    expect(res.status).toBe(200)
    const byId = new Map(res.data.data.map((entry) => [entry.id, entry]))
    return {
      access: Object.fromEntries([STANDARD, PREMIUM, LOCKED].map((id) => [id, byId.get(id)?.access])),
      pricedModels: res.data.data.filter((entry) => entry.price !== null && entry.id.startsWith("openrouter:")),
    }
  }

  test("a member sees premium models greyed until an admin turns them on, with no guessed OpenRouter price", async () => {
    const before = await memberCatalog()

    const patch = await owner.request("PATCH", `/api/workspaces/${workspaceId}/workspace-settings`, {
      premiumModels: true,
    })
    expect(patch.status).toBe(200)
    const after = await memberCatalog()

    expect({ before, after }).toEqual({
      before: {
        access: { [STANDARD]: "available", [PREMIUM]: "premium_disabled", [LOCKED]: "plan_locked" },
        pricedModels: [],
      },
      after: {
        access: { [STANDARD]: "available", [PREMIUM]: "available", [LOCKED]: "plan_locked" },
        pricedModels: [],
      },
    })
  })

  test("a member cannot turn premium models on", async () => {
    const res = await member.request("PATCH", `/api/workspaces/${workspaceId}/workspace-settings`, {
      premiumModels: true,
    })
    expect(res.status).toBe(403)
  })
})
