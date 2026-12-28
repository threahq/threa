import { APICallError, NoObjectGeneratedError } from "ai"
import { assertNoHeldConnection } from "@threahq/backend-common"
import { createWebSearchEngines } from "@threahq/agent-runtime"
import { OpenRouterRequestError } from "@threahq/enclave/src/llm"
import type {
  EvalSuite,
  EvalContext,
  EvalPermutation,
  CaseResult,
  PermutationResult,
  SuiteResult,
  RunnerOptions,
} from "./types"
import { createSpendGuard, createUsageAccumulator, type ModelCallTracker, type SpendGuard } from "./types"
import { setupEvalDatabase, setupEvalTemplate, type EvalDatabaseResult, type EvalTemplateResult } from "./database"
import {
  createAI,
  type AI,
  type EmbedManyOptions,
  type EmbedOptions,
  type GenerateDecisionsOptions,
  type GenerateObjectOptions,
  type GenerateTextOptions,
  type GenerateTextWithToolsOptions,
} from "@threahq/agent-runtime"
import type { UsageAccumulator } from "./types"
import { createWorkspaceFixture, loadWorkspaceFixture, type WorkspaceFixture } from "../fixtures/workspace"
import { loadConfigFile } from "./config-loader"
import type { ComponentOverrides } from "./config-types"
import { createStaticConfigResolver } from "../../src/lib/ai/static-config-resolver"
import { createEvalConfigResolverFromYaml } from "./eval-config-resolver"

const colors = {
  reset: "\x1b[0m",
  green: "\x1b[32m",
  red: "\x1b[31m",
  yellow: "\x1b[33m",
  cyan: "\x1b[36m",
  dim: "\x1b[2m",
}

function formatDuration(ms: number): string {
  if (ms < 1000) return `${ms}ms`
  if (ms < 60000) return `${(ms / 1000).toFixed(1)}s`
  return `${(ms / 60000).toFixed(1)}m`
}

function formatValue(value: unknown, maxLength = 300): string {
  if (value === undefined) return "undefined"
  if (value === null) return "null"

  let str: string
  if (typeof value === "string") {
    str = value
  } else {
    try {
      str = JSON.stringify(value, null, 2)
    } catch {
      str = String(value)
    }
  }

  if (str.length > maxLength) {
    return str.slice(0, maxLength) + "... (truncated)"
  }
  return str
}

function indent(str: string, spaces: number): string {
  const pad = " ".repeat(spaces)
  return str
    .split("\n")
    .map((line) => pad + line)
    .join("\n")
}

export function createEvalAI(): AI {
  const apiKey = process.env.OPENROUTER_API_KEY
  if (!apiKey) {
    throw new Error("OPENROUTER_API_KEY environment variable is required for evals")
  }

  const anthropicApiKey = process.env.ANTHROPIC_API_KEY
  const subqApiKey = process.env.SUBQ_API_KEY
  return createAI({
    openrouter: { apiKey },
    anthropic: anthropicApiKey ? { apiKey: anthropicApiKey } : undefined,
    subq: subqApiKey ? { apiKey: subqApiKey } : undefined,
    beforeCall: (functionId) => assertNoHeldConnection(`ai:${functionId}`),
  })
}

export function isCreditRejection(error: unknown): boolean {
  if (APICallError.isInstance(error) && error.statusCode === 402) return true
  if (error instanceof OpenRouterRequestError && error.status === 402) return true
  const parts = [
    error instanceof Error ? error.message : String(error),
    APICallError.isInstance(error) && typeof error.responseBody === "string" ? error.responseBody : "",
  ]
  return /requires more credits|insufficient credit|exceeded your credit|quota exceeded|key limit exceeded/i.test(
    parts.join(" ")
  )
}

export function createModelCallTracker(
  accumulator: UsageAccumulator,
  credit?: { rejections: number },
  spend?: SpendGuard
): ModelCallTracker {
  return async (model, call) => {
    spend?.signal.throwIfAborted()
    if (model) accumulator.recordModel(model)
    let result
    try {
      result = await call()
    } catch (error) {
      if (credit && isCreditRejection(error)) {
        credit.rejections++
        spend?.stop(new Error("OpenRouter rejected a call for insufficient credit: run stopped", { cause: error }))
      }
      throw error
    }
    if (result.usage) {
      accumulator.recordUsage(result.usage)
      spend?.add(result.usage.cost ?? 0)
    }
    return result
  }
}

export function createUsageTrackingAI(
  ai: AI,
  accumulator: UsageAccumulator,
  credit?: { rejections: number },
  spend?: SpendGuard
): AI {
  const track = createModelCallTracker(accumulator, credit, spend)

  return {
    ...ai,
    generateText: (options: GenerateTextOptions) => track(options.model, () => ai.generateText(options)),
    generateObject: <T extends import("zod").ZodType>(options: GenerateObjectOptions<T>) =>
      track(options.model, () => ai.generateObject(options)),
    generateDecisions: (options: GenerateDecisionsOptions) => track(options.model, () => ai.generateDecisions(options)),
    generateTextWithTools: (options: GenerateTextWithToolsOptions) =>
      track(options.modelString, () => ai.generateTextWithTools(options)),
    embed: (options: EmbedOptions) => track(options.model, () => ai.embed(options)),
    embedMany: (options: EmbedManyOptions) => track(options.model, () => ai.embedMany(options)),
  }
}

async function runCase<TInput, TOutput, TExpected>(
  suite: EvalSuite<TInput, TOutput, TExpected>,
  caseItem: (typeof suite.cases)[number],
  ctx: EvalContext
): Promise<CaseResult<TOutput, TExpected>> {
  const startTime = Date.now()

  try {
    if (caseItem.setup) {
      await caseItem.setup(ctx)
    }

    const output = await suite.task(caseItem.input, ctx)

    const evaluations = await Promise.all(
      suite.evaluators.map(async (evaluator) => {
        try {
          return await evaluator.evaluate(output, caseItem.expectedOutput, ctx)
        } catch (error) {
          return {
            name: evaluator.name,
            score: 0,
            passed: false,
            details: `Evaluator error: ${error instanceof Error ? error.message : String(error)}`,
          }
        }
      })
    )

    if (caseItem.teardown) {
      await caseItem.teardown(ctx)
    }

    const durationMs = Date.now() - startTime

    return {
      caseId: caseItem.id,
      caseName: caseItem.name,
      input: caseItem.input,
      output,
      expectedOutput: caseItem.expectedOutput,
      evaluations,
      durationMs,
    }
  } catch (error) {
    const durationMs = Date.now() - startTime

    if (caseItem.teardown) {
      try {
        await caseItem.teardown(ctx)
      } catch {}
    }

    return {
      caseId: caseItem.id,
      caseName: caseItem.name,
      input: caseItem.input,
      output: undefined as TOutput,
      expectedOutput: caseItem.expectedOutput,
      evaluations: [],
      durationMs,
      error: error instanceof Error ? error : new Error(String(error)),
    }
  }
}

interface PermutationRunOptions extends RunnerOptions {
  judgeModel?: string
  componentOverrides?: ComponentOverrides
}

async function setupRunDatabase(
  suite: Pick<EvalSuite<unknown, unknown, unknown>, "name" | "reusesDatabase" | "simClock">,
  label: string,
  options: Pick<RunnerOptions, "fromDatabase" | "keepDatabase">
): Promise<{ dbResult: EvalDatabaseResult; fixture: WorkspaceFixture }> {
  if (options.fromDatabase && !suite.reusesDatabase) {
    throw new Error(`Suite ${suite.name} cannot run from a kept database: its setup would seed over it`)
  }
  const dbResult = await setupEvalDatabase({
    label,
    from: options.fromDatabase,
    keep: options.keepDatabase,
    simClock: suite.simClock,
  })
  try {
    if (!options.fromDatabase) return { dbResult, fixture: await createWorkspaceFixture(dbResult.pool) }
    console.log(`${colors.dim}Cloned ${options.fromDatabase} into ${dbResult.databaseName}${colors.reset}`)
    return { dbResult, fixture: await loadWorkspaceFixture(dbResult.pool) }
  } catch (error) {
    await dbResult.cleanup()
    throw error
  }
}

async function runPermutation<TInput, TOutput, TExpected>(
  suite: EvalSuite<TInput, TOutput, TExpected>,
  permutation: EvalPermutation,
  dbResult: EvalDatabaseResult,
  ai: AI,
  fixture: WorkspaceFixture,
  options: PermutationRunOptions
): Promise<PermutationResult<TOutput, TExpected>> {
  const startTime = Date.now()
  const cases: CaseResult<TOutput, TExpected>[] = []

  const casesToRun = options.cases ? suite.cases.filter((c) => options.cases!.includes(c.id)) : suite.cases

  const usageAccumulator = createUsageAccumulator()

  const credit = { rejections: 0 }
  const spend = options.spend ?? createSpendGuard()
  const trackingAI = createUsageTrackingAI(ai, usageAccumulator, credit, spend)
  const trackModelCall = createModelCallTracker(usageAccumulator, credit, spend)

  const baseResolver = createStaticConfigResolver()
  const yamlResolver = createEvalConfigResolverFromYaml(baseResolver, options.componentOverrides)
  const hasCliPermutation = Boolean(options.model)
  const configResolver: typeof yamlResolver = hasCliPermutation
    ? {
        resolve: async (path: string) => ({
          ...(await yamlResolver.resolve(path)),
          modelId: permutation.model,
          ...(permutation.temperature !== undefined ? { temperature: permutation.temperature } : {}),
        }),
      }
    : yamlResolver

  const ctx: EvalContext = {
    pool: dbResult.pool,
    ai: trackingAI,
    workspaceId: fixture.workspaceId,
    userId: fixture.userId,
    permutation,
    usage: usageAccumulator,
    trackModelCall,
    signal: spend.signal,
    credentials: {
      webSearchEngines: createWebSearchEngines({
        exa: process.env.EXA_API_KEY || undefined,
        serper: process.env.SERPER_API_KEY || undefined,
      }),
    },
    judgeModel: options.judgeModel,
    componentOverrides: options.componentOverrides,
    configResolver,
    baseConfigResolver: baseResolver,
    reusedDatabase: options.fromDatabase,
    connectionString: dbResult.connectionString,
    clock: dbResult.clock,
  }

  if (suite.setup) {
    await suite.setup(ctx)
  }

  const runs = Math.max(1, options.runs ?? 1)
  const totalCases = casesToRun.length
  for (let run = 1; run <= runs; run++) {
    if (runs > 1) {
      console.log(`  ${colors.cyan}— run ${run}/${runs} —${colors.reset}`)
    }
    for (let i = 0; i < casesToRun.length; i++) {
      spend.signal.throwIfAborted()
      const caseItem = casesToRun[i]
      const caseNum = i + 1

      process.stdout.write(`  ${colors.dim}[${caseNum}/${totalCases}]${colors.reset} ${caseItem.name}... `)

      const result = await runCase(suite, caseItem, ctx)
      cases.push(result)

      const passed = !result.error && result.evaluations.every((e) => e.passed)
      let status = `${colors.red}FAIL${colors.reset}`
      if (result.error) status = `${colors.red}ERROR${colors.reset}`
      else if (passed) status = `${colors.green}PASS${colors.reset}`
      console.log(`${status} ${colors.dim}(${formatDuration(result.durationMs)})${colors.reset}`)

      if (result.error) {
        console.log(`    ${colors.red}${result.error.message}${colors.reset}`)
        if (NoObjectGeneratedError.isInstance(result.error) && result.error.text) {
          console.log(`    ${colors.dim}Raw response: ${formatValue(result.error.text, 200)}${colors.reset}`)
        }
      } else if (!passed) {
        for (const evaluation of result.evaluations.filter((e) => !e.passed)) {
          console.log(
            `    ${colors.yellow}${evaluation.name}: ${evaluation.details || `score=${evaluation.score}`}${colors.reset}`
          )
        }
      }
    }
  }

  if (suite.teardown) {
    await suite.teardown(ctx)
  }

  const runEvaluations = suite.runEvaluators ? await Promise.all(suite.runEvaluators.map((e) => e.evaluate(cases))) : []

  const totalUsage = usageAccumulator.getTotal()
  const executedModels = usageAccumulator.getModels()

  if (credit.rejections > 0) {
    throw new Error(
      `${credit.rejections} model call(s) were rejected for insufficient OpenRouter credit or a key spending limit. This run did not ` +
        `measure the models and its numbers must not be compared — top up the key's limit and re-run.`
    )
  }
  spend.signal.throwIfAborted()

  if (
    (options.model || getPrimaryComponentOverride(suite.name, options.componentOverrides)?.model) &&
    !(permutation.model in executedModels)
  ) {
    throw new Error(
      `Model override ${permutation.model} never executed — AI calls used: ${Object.keys(executedModels).join(", ")}. ` +
        `The comparison would be invalid; check the ConfigResolver wiring.`
    )
  }

  return {
    permutation,
    cases,
    runEvaluations,
    runs,
    executedModels,
    totalDurationMs: Date.now() - startTime,
    usage: {
      inputTokens: totalUsage.inputTokens,
      outputTokens: totalUsage.outputTokens,
      reasoningTokens: totalUsage.reasoningTokens,
      totalCost: totalUsage.totalCost,
    },
  }
}

async function runPermutationIsolated<TInput, TOutput, TExpected>(
  suite: EvalSuite<TInput, TOutput, TExpected>,
  permutation: EvalPermutation,
  template: EvalTemplateResult,
  ai: AI,
  options: PermutationRunOptions
): Promise<PermutationResult<TOutput, TExpected>> {
  const modelLabel = permutation.model.split("/").pop() || permutation.model
  const dbResult = await template.clone(modelLabel)

  try {
    const fixture = await createWorkspaceFixture(dbResult.pool)

    const permLabel = permutation.runTitle || permutation.model
    console.log(`\n${colors.yellow}Permutation: ${permLabel}${colors.reset}`)

    return await runPermutation(suite, permutation, dbResult, ai, fixture, options)
  } finally {
    await dbResult.cleanup()
  }
}

function formatCost(cost: number): string {
  if (cost === 0) return "-"
  if (cost < 0.001) return `$${cost.toFixed(6)}`
  if (cost < 0.01) return `$${cost.toFixed(4)}`
  return `$${cost.toFixed(3)}`
}

function printComparisonTable<TOutput, TExpected>(results: PermutationResult<TOutput, TExpected>[]): void {
  if (results.length < 2) return

  console.log("\n" + "=".repeat(90))
  console.log(`${colors.cyan}Model Comparison${colors.reset}`)
  console.log("=".repeat(90))

  console.log(
    `${"Model".padEnd(35)} ${"Pass".padStart(6)} ${"Fail".padStart(6)} ${"Rate".padStart(8)} ${"Time".padStart(10)} ${"Cost".padStart(12)}`
  )
  console.log("-".repeat(90))

  const sorted = [...results].sort((a, b) => {
    const aRate = a.cases.filter((c) => !c.error && c.evaluations.every((e) => e.passed)).length / a.cases.length
    const bRate = b.cases.filter((c) => !c.error && c.evaluations.every((e) => e.passed)).length / b.cases.length
    return bRate - aRate
  })

  for (const permResult of sorted) {
    const passed = permResult.cases.filter((c) => !c.error && c.evaluations.every((e) => e.passed)).length
    const failed = permResult.cases.length - passed
    const rate = ((passed / permResult.cases.length) * 100).toFixed(1) + "%"
    const model = permResult.permutation.model.split("/").pop() || permResult.permutation.model
    const cost = permResult.usage?.totalCost ?? 0

    let rateColor = colors.red
    if (passed === permResult.cases.length) rateColor = colors.green
    else if (passed > failed) rateColor = colors.yellow

    console.log(
      `${model.padEnd(35)} ${String(passed).padStart(6)} ${String(failed).padStart(6)} ${rateColor}${rate.padStart(8)}${colors.reset} ${formatDuration(permResult.totalDurationMs).padStart(10)} ${formatCost(cost).padStart(12)}`
    )
  }

  console.log("=".repeat(90))
}

export function printSummary<TOutput, TExpected>(result: SuiteResult<TOutput, TExpected>): void {
  console.log("\n" + "=".repeat(60))
  console.log(`${colors.cyan}Suite: ${result.suiteName}${colors.reset}`)
  console.log("=".repeat(60))

  for (const permResult of result.permutations) {
    const { permutation, cases, totalDurationMs } = permResult
    const passedCases = cases.filter((c) => !c.error && c.evaluations.every((e) => e.passed))
    const failedCases = cases.filter((c) => c.error || c.evaluations.some((e) => !e.passed))

    if (permutation.runTitle) {
      console.log(`\nRun: ${permutation.runTitle}`)
      console.log(`  Model: ${permutation.model}`)
    } else {
      console.log(`\nPermutation: ${permutation.model}`)
    }
    if (permutation.temperature !== undefined) {
      console.log(`  Temperature: ${permutation.temperature}`)
    }
    if (permutation.promptVariant) {
      console.log(`  Prompt Variant: ${permutation.promptVariant}`)
    }

    console.log(
      `\n  ${colors.green}Passed: ${passedCases.length}${colors.reset}  ${colors.red}Failed: ${failedCases.length}${colors.reset}  ${colors.dim}Duration: ${formatDuration(totalDurationMs)}${colors.reset}`
    )

    const executedEntries = Object.entries(permResult.executedModels ?? {})
    if (executedEntries.length > 0) {
      console.log(
        `  ${colors.dim}Executed: ${executedEntries.map(([m, n]) => `${m} (${n} calls)`).join(", ")}${colors.reset}`
      )
    }

    if (permResult.runs > 1) {
      console.log(`\n  Cases (pass rate over ${permResult.runs} runs):`)
      const byCase = new Map<string, { name: string; passes: number; total: number }>()
      for (const caseResult of cases) {
        const passed = !caseResult.error && caseResult.evaluations.every((e) => e.passed)
        const agg = byCase.get(caseResult.caseId) ?? { name: caseResult.caseName, passes: 0, total: 0 }
        agg.passes += passed ? 1 : 0
        agg.total += 1
        byCase.set(caseResult.caseId, agg)
      }
      for (const [caseId, agg] of byCase) {
        const rate = agg.passes / agg.total
        let mark = `${colors.yellow}~${colors.reset}`
        if (rate === 1) mark = `${colors.green}✓${colors.reset}`
        else if (rate === 0) mark = `${colors.red}✗${colors.reset}`
        console.log(`    ${mark} ${agg.passes}/${agg.total} ${agg.name} ${colors.dim}(${caseId})${colors.reset}`)
      }
      if (permResult.runEvaluations.length > 0) {
        console.log("\n  Run Evaluations (across all runs):")
        for (const evaluation of permResult.runEvaluations) {
          const status = evaluation.passed ? colors.green : colors.red
          console.log(`    ${status}${evaluation.name}: ${evaluation.score}${colors.reset}`)
          if (evaluation.details) console.log(`      ${colors.dim}${evaluation.details}${colors.reset}`)
        }
      }
      continue
    }

    console.log("\n  Cases:")
    for (const caseResult of cases) {
      const passed = !caseResult.error && caseResult.evaluations.every((e) => e.passed)

      if (passed) {
        console.log(`    ${colors.green}✓${colors.reset} ${caseResult.caseName}`)
      } else {
        console.log(`    ${colors.red}✗${colors.reset} ${caseResult.caseName}`)

        if (caseResult.error) {
          console.log(`      ${colors.red}Error: ${caseResult.error.message}${colors.reset}`)

          if (NoObjectGeneratedError.isInstance(caseResult.error) && caseResult.error.text) {
            console.log(`      ${colors.dim}Raw response:${colors.reset}`)
            console.log(`${colors.dim}${indent(formatValue(caseResult.error.text, 500), 8)}${colors.reset}`)
          }

          console.log(`      ${colors.dim}Input:${colors.reset}`)
          console.log(`${colors.dim}${indent(formatValue(caseResult.input), 8)}${colors.reset}`)
        } else {
          for (const evaluation of caseResult.evaluations.filter((e) => !e.passed)) {
            console.log(`      ${colors.yellow}${evaluation.name}: ${evaluation.score}${colors.reset}`)
            if (evaluation.details) {
              console.log(`        ${colors.dim}${evaluation.details}${colors.reset}`)
            }
          }

          console.log(`      ${colors.dim}Input:${colors.reset}`)
          console.log(`${colors.dim}${indent(formatValue(caseResult.input), 8)}${colors.reset}`)

          console.log(`      ${colors.dim}Output:${colors.reset}`)
          console.log(`${colors.dim}${indent(formatValue(caseResult.output), 8)}${colors.reset}`)

          console.log(`      ${colors.dim}Expected:${colors.reset}`)
          console.log(`${colors.dim}${indent(formatValue(caseResult.expectedOutput), 8)}${colors.reset}`)
        }
      }
    }

    if (permResult.runEvaluations.length > 0) {
      console.log("\n  Run Evaluations:")
      for (const evaluation of permResult.runEvaluations) {
        const status = evaluation.passed ? colors.green : colors.red
        console.log(`    ${status}${evaluation.name}: ${evaluation.score}${colors.reset}`)
        if (evaluation.details) console.log(`      ${colors.dim}${evaluation.details}${colors.reset}`)
      }
    }
  }

  console.log("\n" + "=".repeat(60))
}

export async function runSuite<TInput, TOutput, TExpected>(
  suite: EvalSuite<TInput, TOutput, TExpected>,
  options: RunnerOptions = {}
): Promise<SuiteResult<TOutput, TExpected>> {
  console.log(`\n${colors.cyan}Running suite: ${suite.name}${colors.reset}`)
  if (suite.description) {
    console.log(`${colors.dim}${suite.description}${colors.reset}`)
  }

  const ai = createEvalAI()

  let permutations = suite.defaultPermutations
  if (options.model) {
    const models = options.model.split(",").map((m) => m.trim())
    permutations = models.map((model) => ({
      model,
      temperature: options.temperature,
    }))
  }

  const permutationResults: PermutationResult<TOutput, TExpected>[] = []

  const useParallel = permutations.length > 1 && (options.parallel ?? 1) > 1

  if (options.keepDatabase && permutations.length > 1) {
    throw new Error("--keep-db keeps one setup's database; run a single permutation")
  }

  if (useParallel && options.fromDatabase) {
    throw new Error("--from-db runs permutations sequentially; drop -p")
  }

  if (useParallel) {
    console.log(`\n${colors.dim}Setting up template database...${colors.reset}`)
    const template = await setupEvalTemplate(suite.name, { simClock: suite.simClock })
    const spend = options.spend ?? createSpendGuard()
    const permutationOptions = { ...options, spend }

    try {
      const concurrency = Math.min(options.parallel ?? 4, permutations.length)
      console.log(
        `${colors.dim}Running ${permutations.length} permutations with ${concurrency} parallel workers${colors.reset}`
      )

      const chunks: EvalPermutation[][] = []
      for (let i = 0; i < permutations.length; i += concurrency) {
        chunks.push(permutations.slice(i, i + concurrency))
      }

      for (const chunk of chunks) {
        const settled = await Promise.allSettled(
          chunk.map((permutation) =>
            runPermutationIsolated(suite, permutation, template, ai, permutationOptions).catch((error: unknown) => {
              spend.stop(error instanceof Error ? error : new Error(String(error)))
              throw error
            })
          )
        )
        const failure = settled.find((result) => result.status === "rejected")
        if (failure) throw failure.reason
        permutationResults.push(...settled.flatMap((result) => (result.status === "fulfilled" ? [result.value] : [])))
      }
    } finally {
      await template.cleanup()
    }
  } else {
    const { dbResult, fixture } = await setupRunDatabase(suite, suite.name, options)

    try {
      for (const permutation of permutations) {
        const permLabel = permutation.runTitle || permutation.model
        console.log(`\n${colors.yellow}Permutation: ${permLabel}${colors.reset}`)

        const permResult = await runPermutation(suite, permutation, dbResult, ai, fixture, options)
        permutationResults.push(permResult)
      }
    } finally {
      await dbResult.cleanup()
    }
  }

  const result: SuiteResult<TOutput, TExpected> = {
    suiteName: suite.name,
    permutations: permutationResults,
  }

  printSummary(result)

  printComparisonTable(permutationResults)

  return result
}

export async function runSuites(
  suites: EvalSuite<unknown, unknown, unknown>[],
  options: RunnerOptions = {}
): Promise<SuiteResult<unknown, unknown>[]> {
  const suitesToRun = options.suite ? suites.filter((s) => s.name === options.suite) : suites

  if (suitesToRun.length === 0) {
    if (options.suite) {
      console.log(`${colors.red}No suite found with name: ${options.suite}${colors.reset}`)
      console.log(`Available suites: ${suites.map((s) => s.name).join(", ")}`)
    } else {
      console.log(`${colors.yellow}No suites to run${colors.reset}`)
    }
    return []
  }

  const results: SuiteResult<unknown, unknown>[] = []

  for (const suite of suitesToRun) {
    const result = await runSuite(suite, options)
    results.push(result)
  }

  console.log("\n" + "=".repeat(60))
  console.log(`${colors.cyan}Overall Summary${colors.reset}`)
  console.log("=".repeat(60))

  let totalPassed = 0
  let totalFailed = 0

  for (const result of results) {
    for (const permResult of result.permutations) {
      for (const caseResult of permResult.cases) {
        if (!caseResult.error && caseResult.evaluations.every((e) => e.passed)) {
          totalPassed++
        } else {
          totalFailed++
        }
      }
    }
  }

  console.log(
    `\n${colors.green}Total Passed: ${totalPassed}${colors.reset}  ${colors.red}Total Failed: ${totalFailed}${colors.reset}`
  )

  return results
}

const companionBackedSuites = new Set(["persona-style", "brief-correction", "doc-edit", "multimodal-vision"])
export function getPrimaryComponentOverride(suiteName: string, components?: ComponentOverrides) {
  return components?.[suiteName] ?? (companionBackedSuites.has(suiteName) ? components?.companion : undefined)
}

export async function runFromConfigFile(
  configPath: string,
  allSuites: EvalSuite<unknown, unknown, unknown>[],
  baseOptions: Omit<RunnerOptions, "model" | "cases"> = {}
): Promise<SuiteResult<unknown, unknown>[]> {
  console.log(`\n${colors.cyan}Loading config file: ${configPath}${colors.reset}`)

  const config = loadConfigFile(configPath)
  const suiteRuns = baseOptions.suite ? config.suites.filter((s) => s.name === baseOptions.suite) : config.suites
  if (baseOptions.suite && suiteRuns.length === 0) {
    throw new Error(
      `Config ${configPath} has no runs for suite "${baseOptions.suite}" (it defines: ${[...new Set(config.suites.map((s) => s.name))].join(", ")})`
    )
  }
  console.log(`${colors.dim}Found ${suiteRuns.length} suite run(s) in config${colors.reset}`)

  const ai = createEvalAI()

  const results: SuiteResult<unknown, unknown>[] = []

  for (const runConfig of suiteRuns) {
    const suite = allSuites.find((s) => s.name === runConfig.name)
    if (!suite) {
      console.log(`${colors.red}Unknown suite: ${runConfig.name}${colors.reset}`)
      console.log(`Available suites: ${allSuites.map((s) => s.name).join(", ")}`)
      continue
    }

    console.log(`\n${colors.cyan}Running suite: ${suite.name}${colors.reset}`)
    console.log(`${colors.yellow}Run: ${runConfig.title}${colors.reset}`)
    if (suite.description) {
      console.log(`${colors.dim}${suite.description}${colors.reset}`)
    }

    const basePermutation = suite.defaultPermutations[0] || { model: "openrouter:anthropic/claude-haiku-4.5" }

    const primaryOverride = getPrimaryComponentOverride(suite.name, runConfig.components)
    const mainModel = primaryOverride?.model ?? basePermutation.model
    const mainTemperature = primaryOverride?.temperature ?? basePermutation.temperature

    const permutation: EvalPermutation = {
      model: mainModel,
      temperature: mainTemperature,
      promptVariant: primaryOverride?.prompt,
      runTitle: runConfig.title,
    }

    const runOptions: PermutationRunOptions = {
      ...baseOptions,
      cases: runConfig.cases,
      componentOverrides: runConfig.components,
    }

    const { dbResult, fixture } = await setupRunDatabase(
      suite,
      `${suite.name}-${runConfig.title.replace(/\s+/g, "-")}`,
      baseOptions
    )

    try {
      const permLabel = permutation.runTitle || permutation.model
      console.log(`\n${colors.yellow}Permutation: ${permLabel}${colors.reset}`)

      const permResult = await runPermutation(suite, permutation, dbResult, ai, fixture, runOptions)

      const result: SuiteResult<unknown, unknown> = {
        suiteName: `${suite.name}: ${runConfig.title}`,
        permutations: [permResult],
      }

      printSummary(result)
      results.push(result)
      await baseOptions.onSuiteResult?.(results)
    } finally {
      await dbResult.cleanup()
    }
  }

  console.log("\n" + "=".repeat(60))
  console.log(`${colors.cyan}Overall Summary (Config File)${colors.reset}`)
  console.log("=".repeat(60))

  let totalPassed = 0
  let totalFailed = 0

  for (const result of results) {
    for (const permResult of result.permutations) {
      for (const caseResult of permResult.cases) {
        if (!caseResult.error && caseResult.evaluations.every((e) => e.passed)) {
          totalPassed++
        } else {
          totalFailed++
        }
      }
    }
  }

  console.log(
    `\n${colors.green}Total Passed: ${totalPassed}${colors.reset}  ${colors.red}Total Failed: ${totalFailed}${colors.reset}`
  )

  return results
}
