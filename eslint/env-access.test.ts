import { describe, expect, test } from "bun:test"
import { ESLint } from "eslint"
import path from "node:path"
import { REPO_ROOT } from "./lib/oxlint"

interface EnvCase {
  file: string
  code: string
  flags: Array<"numeric-parse" | "env-access">
  why: string
}

const NUMERIC = "INV-12: parse a numeric env var"
const ACCESS = "INV-12: read the environment"

async function lintCases(packageDir: string, cases: readonly EnvCase[]) {
  const eslint = new ESLint({
    cwd: path.join(REPO_ROOT, packageDir),
    overrideConfigFile: path.join(REPO_ROOT, packageDir, "eslint.config.js"),
  })
  const actual = []
  for (const { file, code, why } of cases) {
    const [result] = await eslint.lintText(code, { filePath: path.join(REPO_ROOT, packageDir, file) })
    const fatal = result!.messages.find((message) => message.fatal)
    if (fatal) throw new Error(`case "${why}" did not lint: ${fatal.message}`)
    const restricted = result!.messages.filter((message) => message.ruleId === "no-restricted-syntax")
    actual.push({
      why,
      flags: [
        ...(restricted.some((message) => message.message.startsWith(NUMERIC)) ? ["numeric-parse"] : []),
        ...(restricted.some((message) => message.message.startsWith(ACCESS)) ? ["env-access"] : []),
      ],
    })
  }
  return { actual, expected: cases.map(({ why, flags }) => ({ why, flags })) }
}

describe("numeric env tunables go through one throwing helper, and only config modules read the environment (INV-12)", () => {
  test("apps/backend", async () => {
    const { actual, expected } = await lintCases("apps/backend", [
      {
        file: "src/server.ts",
        code: "export const ms = Number(process.env.QUEUE_POLL_INTERVAL_MS) || 500",
        flags: ["numeric-parse", "env-access"],
        why: "Number(process.env.X) || default outside the config module",
      },
      {
        file: "src/lib/env.ts",
        code: "export const port = Number(process.env.PORT) || 3001",
        flags: ["numeric-parse"],
        why: "Number(process.env.X) inside the config module",
      },
      {
        file: "src/lib/env.ts",
        code: "export const n = parseInt(process.env.PORT ?? '3001', 10)",
        flags: ["numeric-parse"],
        why: "parseInt over a defaulted env read",
      },
      {
        file: "src/lib/env.ts",
        code: "export const n = Number.parseFloat(Bun.env.RATIO)",
        flags: ["numeric-parse"],
        why: "Number.parseFloat over Bun.env",
      },
      {
        file: "src/lib/env.ts",
        code: "export const n = +process.env.PORT!",
        flags: ["numeric-parse"],
        why: "unary plus over an env read",
      },
      {
        file: "src/lib/env.ts",
        code: "export const load = (env: Record<string, string>) => Number(env.PORT) || 3001",
        flags: ["numeric-parse"],
        why: "Number over an injected env record",
      },
      {
        file: "src/lib/env.ts",
        code: "export const load = (env: Record<string, string>) => +env.PORT",
        flags: ["numeric-parse"],
        why: "unary plus over an injected env record",
      },
      {
        file: "src/lib/env.ts",
        code: "import { readPositiveInt } from '@threahq/backend-common'\nexport const port = readPositiveInt(process.env, 'PORT', 3001)",
        flags: [],
        why: "the helper reading the environment in the config module",
      },
      {
        file: "src/features/link-previews/config.ts",
        code: "export const origins = () => process.env.CORS_ALLOWED_ORIGINS",
        flags: ["env-access"],
        why: "a feature reading the environment",
      },
      {
        file: "src/features/calls/config.ts",
        code: "export const ms = Bun.env.CALL_EMPTY_GRACE_MS",
        flags: ["env-access"],
        why: "Bun.env is the same environment",
      },
      {
        file: "src/features/calls/config.ts",
        code: "export const env = import.meta.env",
        flags: ["env-access"],
        why: "import.meta.env is the same environment",
      },
      {
        file: "src/features/calls/config.ts",
        code: "export const env = process['env']",
        flags: ["env-access"],
        why: "a computed process['env'] is the same environment",
      },
      {
        file: "src/features/calls/config.ts",
        code: "const { env } = process\nexport const ms = env.CALL_EMPTY_GRACE_MS",
        flags: ["env-access"],
        why: "destructuring env off process is the same environment",
      },
      {
        file: "src/server.ts",
        code: "export const start = (config: { queue: { pollIntervalMs: number } }) => config.queue.pollIntervalMs",
        flags: [],
        why: "a value passed in from config",
      },
      {
        file: "src/features/sandboxes/docker-runner.ts",
        code: "export const childEnv = { ...process.env, TOKEN: 't' }",
        flags: [],
        why: "an allowlisted reader forwarding the environment",
      },
      {
        file: "src/lib/env.test.ts",
        code: "process.env.QUEUE_POLL_INTERVAL_MS = String(Number(process.env.X) || 1)",
        flags: [],
        why: "a test arranging the environment",
      },
    ])
    expect(actual).toEqual(expected)
  })

  test("backend packages through backendPackageLintConfig", async () => {
    const { actual, expected } = await lintCases("packages/backend-common", [
      {
        file: "src/db/index.ts",
        code: "export const max = Number(process.env.DATABASE_POOL_MAX) || 30",
        flags: ["numeric-parse", "env-access"],
        why: "a library sizing its own pool from the environment",
      },
      {
        file: "src/logger.ts",
        code: "export const level = process.env.LOG_LEVEL || 'info'",
        flags: [],
        why: "the allowlisted logger",
      },
      {
        file: "src/logger.ts",
        code: "export const n = Number(process.env.LOG_DEPTH) || 3",
        flags: ["numeric-parse"],
        why: "an allowlisted reader still parses numbers through the helper",
      },
    ])
    expect(actual).toEqual(expected)
  })
})
