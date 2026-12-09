import { describe, expect, test } from "bun:test"
import { duplicateProblems, literalSets, sourceSets } from "./check-literal-sets"

const TYPES_SOURCE = [
  'export const INVITATION_STATUSES = ["pending", "accepted", "expired", "revoked"] as const',
  "export type InvitationStatus = (typeof INVITATION_STATUSES)[number]",
  'export const CommandKinds = { SERVER: "server", CLIENT: "client-action", BOT: "bot-runtime" } as const',
  'export type MentionActorType = "user" | "persona" | "bot"',
  'export const personaConfigStatusSchema = z.enum(["active", "disabled", "archived"])',
  'export const PAIR = ["a", "b"] as const',
  'const PRIVATE_SET = ["x", "y", "z"] as const',
].join("\n")

const SOURCES = sourceSets("packages/types/src/constants.ts", TYPES_SOURCE)

function problemsIn(file: string, code: string): string[] {
  return duplicateProblems(SOURCES, literalSets(file, code))
}

describe("check-literal-sets", () => {
  test("collects exported as const arrays, as const object values, literal unions and z.enum arrays", () => {
    expect(SOURCES.map((source) => source.name)).toEqual([
      "INVITATION_STATUSES",
      "CommandKinds",
      "MentionActorType",
      "personaConfigStatusSchema",
    ])
  })

  test.each([
    ["an inline union", 'interface Row { status: "pending" | "accepted" | "revoked" | "expired" }'],
    ["a nullable inline union", 'let status: "pending" | "accepted" | "revoked" | "expired" | null = null'],
    ["a z.enum literal array", 'const schema = z.enum(["revoked", "pending", "accepted", "expired"])'],
    ["an as const array", 'export const SCHEMES = ["user", "persona", "bot"] as const'],
    ["a cast to an inline union", 'const kind = raw as "server" | "client-action" | "bot-runtime"'],
    ["a union matching a z.enum source", 'type Status = "active" | "disabled" | "archived"'],
  ])("flags %s that copies a @threahq/types set", (_why, code) => {
    expect(problemsIn("apps/backend/src/features/x/service.ts", code)).toHaveLength(1)
  })

  test("names the owning constant and the copy's location", () => {
    expect(
      problemsIn("apps/control-plane/src/x.ts", '\nconst s = z.enum(["pending", "accepted", "expired", "revoked"])')
    ).toEqual([
      'apps/control-plane/src/x.ts:2 redeclares z.enum ["accepted","expired","pending","revoked"], which @threahq/types exports as INVITATION_STATUSES (packages/types/src/constants.ts)',
    ])
  })

  test.each([
    ["the imported constant", "const schema = z.enum(INVITATION_STATUSES)"],
    ["a subset of a source set", 'type Live = "pending" | "accepted"'],
    ["a superset of a source set", 'type Any = "pending" | "accepted" | "expired" | "revoked" | "draft"'],
    ["a set equal to a two-member source", 'const PAIRED = ["a", "b"] as const'],
    ["a set equal to an unexported types constant", 'type Letters = "x" | "y" | "z"'],
    ["a plain mutable array", 'const statuses = ["pending", "accepted", "expired", "revoked"]'],
    ["a union mixing literals and other types", 'type Mixed = "user" | "persona" | "bot" | number'],
  ])("passes %s", (_why, code) => {
    expect(problemsIn("apps/backend/src/features/x/service.ts", code)).toEqual([])
  })

  test("an INV-31-allow marker on the line above or the same line exempts that set only", () => {
    const code = [
      "// INV-31-allow: audit actors only coincide with mention actors",
      'export const ACTORS = ["user", "persona", "bot"] as const',
      'export const OTHER = ["bot", "user", "persona"] as const // INV-31-allow: same coincidence',
      "// INV-31-allow: a marker two lines up does not count",
      "",
      'export const LATER = ["user", "bot", "persona"] as const',
    ].join("\n")

    expect(problemsIn("apps/backend/src/x.ts", code)).toEqual([
      'apps/backend/src/x.ts:6 redeclares as const ["bot","persona","user"], which @threahq/types exports as MentionActorType (packages/types/src/constants.ts)',
    ])
  })

  test("a bare INV-31-allow marker without a reason does not exempt", () => {
    expect(
      problemsIn("apps/backend/src/x.ts", '// INV-31-allow:\nconst A = ["user", "persona", "bot"] as const')
    ).toHaveLength(1)
  })

  test("packages/cli is exempt because its own drift test owns the mirror", () => {
    expect(
      problemsIn("packages/cli/src/tools/constants.ts", 'export const S = ["user", "persona", "bot"] as const')
    ).toEqual([])
  })
})
