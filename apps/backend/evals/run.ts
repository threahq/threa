#!/usr/bin/env bun
/**
 * CLI entry point for running AI evaluations.
 *
 * Usage:
 *   bun run evals/run.ts                         # Run all suites except benchmarks
 *   bun run evals/run.ts -s companion             # Run specific suite
 *   bun run evals/run.ts -s companion -c case-001  # Run specific case
 *   bun run evals/run.ts -m openrouter:openai/gpt-5.4-nano  # Override model
 */

import { parseArgs } from "util"
import { runSuites, runFromConfigFile } from "./framework/runner"
import { rescoreReport } from "./framework/rescore"
import { createSpendGuard, type RunnerOptions } from "./framework/types"
import { companionSuite } from "./suites/companion/suite"
import { streamNamingSuite } from "./suites/stream-naming/suite"
import { boundaryExtractionSuite } from "./suites/boundary-extraction/suite"
import { multimodalVisionSuite } from "./suites/multimodal-vision/suite"
import { imageCaptionSuite } from "./suites/image-caption/suite"
import { memoClassifierSuite } from "./suites/memo-classifier/suite"
import { memorizerSuite } from "./suites/memorizer/suite"
import { briefCorrectionSuite } from "./suites/brief-correction/suite"
import { docEditSuite } from "./suites/doc-edit/suite"
import { personaStyleSuite } from "./suites/persona-style/suite"
import { voicePolishSuite } from "./suites/voice-polish/suite"
import { toolGuardianSuite } from "./suites/tool-guardian/suite"
import { memoryRecallSuite } from "./suites/memory-recall/suite"
import { memoLiveCaptureSuite } from "./suites/memo-live-capture"
import { groupMemBenchSuite, groupMemBenchNoMemorySuite } from "./suites/groupmembench/suite"
import { groupMemBenchRecallSuite } from "./suites/groupmembench/recall"
import { qualifyVoicePolishPermutation } from "./suites/voice-polish/evaluators"
import { decideVoicePolishComparison } from "./suites/voice-polish/reporting"
import { isConfigFilePath } from "./framework/config-loader"

const defaultSuites = [
  companionSuite,
  streamNamingSuite,
  boundaryExtractionSuite,
  multimodalVisionSuite,
  imageCaptionSuite,
  memoClassifierSuite,
  memorizerSuite,
  briefCorrectionSuite,
  docEditSuite,
  personaStyleSuite,
  voicePolishSuite,
  toolGuardianSuite,
  memoryRecallSuite,
  memoLiveCaptureSuite,
]

// Benchmarks need an external dataset checkout and are long, costly runs, so they run only when named with -s.
const allSuites = [...defaultSuites, groupMemBenchSuite, groupMemBenchNoMemorySuite, groupMemBenchRecallSuite]

function printHelp(): void {
  const suiteNames = allSuites.map((s) => s.name).join(", ")
  const suiteList = allSuites
    .map((s) => {
      const name = s.name.padEnd(16)
      const desc = s.description || "No description"
      return `  ${name} - ${desc}`
    })
    .join("\n")

  console.log(`
AI Evaluation Framework

Usage: bun run evals/run.ts [options]

Options:
  -h, --help            Show this help message
  -s, --suite <name>    Run specific suite (${suiteNames})
  -c, --case <id>       Run specific case(s), comma-separated
  -m, --model <ids>     Override model(s), comma-separated for comparison
  --judge <id>          Judge model for every LLM-as-judge evaluator. Use when a
                        candidate under comparison shares the default judge's family.
  -t, --temperature <n> Override temperature (0.0-1.0)
  -p, --parallel <n>    Number of parallel workers (default: 1)
  -r, --runs <n>        Repeat every case n times, report per-case pass rates (default: 1)
  --min-pass-rate <n>   Pass-rate a case must clear when runs > 1 (0.0-1.0, default: 1.0)
  --json <file>         Write machine-readable results JSON to <file>
  --budget <usd>        Stop the run once its model calls have cost this much
  --keep-db             Keep the run's database afterwards and print its name
  --from-db <name>      Clone a kept database instead of seeding: suites that
                        support it skip setup (groupmembench reuses its captured memos)
  --config <file>       Run from YAML config file (ignores -m; -s narrows it to one suite)
  --rescore <file>      Re-run evaluators over a previous --json report's stored
                        generations. No model turns, so no generation cost.
  -v, --verbose         Verbose output

Examples:
  bun run evals/run.ts
    Run all suites except benchmarks (those run only via -s)

  bun run evals/run.ts -s ${allSuites[0]?.name || "suite-name"}
    Run only the ${allSuites[0]?.name || "suite-name"} suite

  bun run evals/run.ts -s ${allSuites[1]?.name || "suite-name"} -c case-001,case-002
    Run specific test cases

  bun run evals/run.ts -m openrouter:openai/gpt-5.4-nano
    Override model for all suites

  bun run evals/run.ts -m openrouter:openai/gpt-5.4-nano,openrouter:anthropic/claude-haiku-4.5 -p 2
    Compare models in parallel

  bun run evals/run.ts --config companion-config.yaml
    Run with detailed per-component configuration from YAML file

Config File Format (YAML):
  suites:
  - name: companion
    title: "Default configuration"
    # No component overrides - uses production defaults

  - name: companion
    title: "Claude models everywhere"
    components:
      companion:
        model: openrouter:anthropic/claude-sonnet-4.5
        temperature: 0.7
      researcher:
        model: openrouter:anthropic/claude-haiku-4.5

Available Suites:
${suiteList}
`)
}

async function main(): Promise<void> {
  const { values } = parseArgs({
    args: Bun.argv.slice(2),
    options: {
      help: { type: "boolean", short: "h" },
      suite: { type: "string", short: "s" },
      case: { type: "string", short: "c" },
      model: { type: "string", short: "m" },
      judge: { type: "string" },
      rescore: { type: "string" },
      temperature: { type: "string", short: "t" },
      parallel: { type: "string", short: "p" },
      runs: { type: "string", short: "r" },
      "min-pass-rate": { type: "string" },
      json: { type: "string" },
      budget: { type: "string" },
      "from-db": { type: "string" },
      "keep-db": { type: "boolean" },
      config: { type: "string" },
      verbose: { type: "boolean", short: "v" },
    },
    allowPositionals: true,
  })

  if (values.help) {
    printHelp()
    process.exit(0)
  }

  // Check for required environment variable
  if (!process.env.OPENROUTER_API_KEY) {
    console.error("Error: OPENROUTER_API_KEY environment variable is required")
    console.error("Set it in your .env file or environment")
    process.exit(1)
  }

  const budgetUsd = values.budget === undefined ? undefined : Number(values.budget)
  if (budgetUsd !== undefined && !(budgetUsd > 0)) {
    console.error("Error: --budget must be a positive number of US dollars")
    process.exit(1)
  }

  // Build runner options
  const options: RunnerOptions = {
    suite: values.suite,
    cases: values.case?.split(",").map((c) => c.trim()),
    model: values.model,
    judgeModel: values.judge,
    temperature: values.temperature ? parseFloat(values.temperature) : undefined,
    parallel: values.parallel ? parseInt(values.parallel, 10) : undefined,
    runs: values.runs ? parseInt(values.runs, 10) : undefined,
    minPassRate: values["min-pass-rate"] ? parseFloat(values["min-pass-rate"]) : undefined,
    jsonOutput: values.json,
    spend: createSpendGuard(budgetUsd),
    fromDatabase: values["from-db"],
    keepDatabase: values["keep-db"],
    verbose: values.verbose,
  }

  // Validate temperature
  if (options.temperature !== undefined && (options.temperature < 0 || options.temperature > 1)) {
    console.error("Error: Temperature must be between 0.0 and 1.0")
    process.exit(1)
  }

  if (options.runs !== undefined && (!Number.isInteger(options.runs) || options.runs < 1)) {
    console.error("Error: --runs must be a positive integer")
    process.exit(1)
  }

  if (options.minPassRate !== undefined && (options.minPassRate < 0 || options.minPassRate > 1)) {
    console.error("Error: --min-pass-rate must be between 0.0 and 1.0")
    process.exit(1)
  }

  // Validate config file path
  if (values.config && !isConfigFilePath(values.config)) {
    console.error("Error: Config file must have .yaml or .yml extension")
    process.exit(1)
  }

  // Validate suite name (only when not using config file)
  if (!values.config && options.suite && !allSuites.some((s) => s.name === options.suite)) {
    console.error(`Error: Unknown suite "${options.suite}"`)
    console.error(`Available suites: ${allSuites.map((s) => s.name).join(", ")}`)
    process.exit(1)
  }

  console.log("╔══════════════════════════════════════════════════════════╗")
  console.log("║              AI Evaluation Framework                      ║")
  console.log("╚══════════════════════════════════════════════════════════╝")

  // Rescore mode: replay evaluators over a previous run's stored generations.
  if (values.rescore) {
    console.log(`\nRescoring stored generations from: ${values.rescore}`)
    const results = await rescoreReport(values.rescore, allSuites as any, {
      judgeModel: options.judgeModel,
      spend: options.spend,
    })
    if (options.jsonOutput) {
      await Bun.write(options.jsonOutput, JSON.stringify(toJsonReport(results), null, 2))
      console.log(`\nResults written to ${options.jsonOutput}`)
    }
    const minPassRate = options.minPassRate ?? 1
    process.exit(hasCaseRateFailures(results as any, minPassRate) ? 1 : 0)
  }

  // Config file mode: run from YAML config
  if (values.config) {
    console.log(`\nRunning from config file: ${values.config}`)
    try {
      const results = await runFromConfigFile(values.config, allSuites as any, {
        verbose: options.verbose,
        parallel: options.parallel,
        runs: options.runs,
        suite: options.suite,
        judgeModel: options.judgeModel,
        fromDatabase: options.fromDatabase,
        keepDatabase: options.keepDatabase,
        spend: options.spend,
        onSuiteResult: options.jsonOutput
          ? async (partial) => {
              await Bun.write(options.jsonOutput!, JSON.stringify(toJsonReport(partial), null, 2))
            }
          : undefined,
      })

      if (options.jsonOutput) {
        await Bun.write(options.jsonOutput, JSON.stringify(toJsonReport(results), null, 2))
        console.log(`\nResults written to ${options.jsonOutput}`)
      }

      const minPassRate = options.minPassRate ?? 1
      const voicePolishDecision = decideVoicePolishComparison(results as any)
      // In a model-comparison config, disqualified challengers are expected input to
      // the selection rule — they must not independently fail the whole command.
      // Keep the generic per-case threshold on the selected production permutation
      // and every non-voice suite; the structured decision owns the other candidates.
      const hasFailures = hasCaseRateFailures(results, minPassRate, voicePolishDecision?.selectedModel ?? undefined)
      const comparisonFailure = voicePolishDecision?.exitAllowed === false
      process.exit(hasFailures || comparisonFailure ? 1 : 0)
    } catch (error) {
      console.error("\nEvaluation failed with error:")
      console.error(error)
      process.exit(1)
    }
  }

  // Standard mode: run with CLI flags
  if (options.suite) {
    console.log(`\nRunning suite: ${options.suite}`)
  } else {
    console.log(`\nRunning all ${defaultSuites.length} default suites`)
  }

  if (options.model) {
    const models = options.model.split(",").map((m: string) => m.trim())
    if (models.length > 1) {
      console.log(`Comparing ${models.length} models: ${models.map((m: string) => m.split("/").pop()).join(", ")}`)
    } else {
      console.log(`Model override: ${options.model}`)
    }
  }

  if (options.parallel && options.parallel > 1) {
    console.log(`Parallel workers: ${options.parallel}`)
  }

  try {
    // Safe cast: runSuites accepts EvalSuite<unknown, unknown, unknown>[] but TypeScript
    // can't unify different generic instantiations. Each suite is processed independently.
    const results = await runSuites((options.suite ? allSuites : defaultSuites) as any, options)

    if (options.jsonOutput) {
      await Bun.write(options.jsonOutput, JSON.stringify(toJsonReport(results), null, 2))
      console.log(`\nResults written to ${options.jsonOutput}`)
    }

    // A case passes when its pass rate over the repeat runs clears the
    // threshold (default 1 = every run, matching single-run behavior).
    const minPassRate = options.minPassRate ?? 1
    const hasFailures = hasCaseRateFailures(results, minPassRate)
    const qualificationFailure = results.some(
      (r) =>
        r.suiteName === "voice-polish" && r.permutations.some((p) => !qualifyVoicePolishPermutation(p as any).qualified)
    )
    const comparisonFailure = decideVoicePolishComparison(results as any)?.exitAllowed === false

    process.exit(hasFailures || qualificationFailure || comparisonFailure ? 1 : 0)
  } catch (error) {
    console.error("\nEvaluation failed with error:")
    console.error(error)
    process.exit(1)
  }
}

export function hasCaseRateFailures(
  results: Array<any>,
  minPassRate: number,
  selectedVoicePolishModel?: string
): boolean {
  return results.some((result) => {
    const isVoicePolish = result.suiteName === "voice-polish" || result.suiteName.startsWith("voice-polish:")
    let permutations = result.permutations
    if (selectedVoicePolishModel && isVoicePolish) {
      permutations = permutations.filter(
        (permutation: any) =>
          permutation.permutation.model === selectedVoicePolishModel &&
          permutation.permutation.promptVariant !== "without-previous"
      )
      // Config files emit one suite result per candidate; non-selected results
      // have no matching permutation here and are intentionally skipped.
      if (permutations.length === 0) return false
    }
    return permutations.some((permutation: any) =>
      aggregateCases(permutation).some((caseResult) => caseResult.passes / caseResult.total < minPassRate)
    )
  })
}

interface CaseAggregate {
  caseId: string
  caseName: string
  passes: number
  total: number
  /** Per-run wall-clock for this case, one entry per run, in run order. */
  durationsMs: number[]
  /** Failing evaluator details from the most recent failing run, for the JSON report. */
  lastFailure?: { name: string; details?: string }[]
}

function aggregateCases(p: {
  cases: Array<{ caseId: string; caseName: string; error?: Error; evaluations: Array<any>; durationMs?: number }>
}): CaseAggregate[] {
  const byCase = new Map<string, CaseAggregate>()
  for (const c of p.cases) {
    const passed = !c.error && c.evaluations.every((e) => e.passed)
    const agg = byCase.get(c.caseId) ?? {
      caseId: c.caseId,
      caseName: c.caseName,
      passes: 0,
      total: 0,
      durationsMs: [],
    }
    agg.passes += passed ? 1 : 0
    agg.total += 1
    if (typeof c.durationMs === "number") agg.durationsMs.push(c.durationMs)
    if (!passed) {
      agg.lastFailure = c.error
        ? [{ name: "error", details: c.error.message }]
        : c.evaluations.filter((e) => !e.passed).map((e) => ({ name: e.name, details: e.details }))
    }
    byCase.set(c.caseId, agg)
  }
  return [...byCase.values()]
}

export function toJsonReport(results: Array<any>) {
  return {
    voicePolishDecision: decideVoicePolishComparison(results),
    suites: results.map((r) => ({
      suiteName: r.suiteName,
      permutations: r.permutations.map((p: any) => ({
        model: p.permutation.model,
        temperature: p.permutation.temperature ?? null,
        promptVariant: p.permutation.promptVariant ?? null,
        runs: p.runs,
        executedModels: p.executedModels,
        usage: p.usage ?? null,
        totalDurationMs: p.totalDurationMs,
        runEvaluations: p.runEvaluations.map((e: any) => ({
          name: e.name,
          score: e.score,
          passed: e.passed,
          details: e.details ?? null,
        })),
        cases: aggregateCases(p).map((c) => ({
          caseId: c.caseId,
          caseName: c.caseName,
          passes: c.passes,
          runs: c.total,
          passRate: c.passes / c.total,
          durationsMs: c.durationsMs,
          lastFailure: c.lastFailure ?? null,
          evaluations: p.cases.filter((item: any) => item.caseId === c.caseId).map((item: any) => item.evaluations),
          trajectories: p.cases
            .filter((item: any) => item.caseId === c.caseId)
            .map((item: any) => item.output?.trajectory ?? null),
          // The raw generations, kept so scoring can be replayed without
          // paying to generate again. Changing an evaluator or a judge is a
          // scoring change; re-running the models for it costs real money and
          // answers a question the stored text already answers.
          expectedOutput: p.cases.find((item: any) => item.caseId === c.caseId)?.expectedOutput ?? null,
          // `?? null` here would hand rescoring a placeholder it cannot tell
          // apart from a real generation. A case that errored has no output, so
          // it is omitted rather than nulled.
          outputs: p.cases
            .filter((item: any) => item.caseId === c.caseId)
            .map((item: any) => item.output)
            .filter((output: unknown) => output !== undefined && output !== null),
        })),
      })),
    })),
  }
}

if (import.meta.main) main()
