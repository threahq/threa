import { Linter } from "eslint"
import tsParser from "@typescript-eslint/parser"
import threaPlugin from "../threa-plugin.js"
import { LINTED_FILES } from "./ratchet"

export interface LintCase {
  code: string
  flagged: boolean
  why: string
  options?: unknown[]
  filename?: string
}

export interface LintCaseOutcome {
  why: string
  flagged: boolean
}

export function lintCases(
  rule: string,
  cases: readonly LintCase[],
  defaults: { filename?: string; options?: unknown[] } = {}
): { actual: LintCaseOutcome[]; expected: LintCaseOutcome[] } {
  if (!threaPlugin.rules?.[rule]) throw new Error(`threa/${rule} is not registered in eslint/threa-plugin.js`)
  const ruleId = `threa/${rule}`
  const linter = new Linter()
  const actual = cases.map(
    ({ code, why, options = defaults.options ?? [], filename = defaults.filename ?? "case.ts" }) => {
      const messages = linter.verify(
        code,
        [
          {
            files: [LINTED_FILES],
            languageOptions: {
              parser: tsParser as Linter.Parser,
              parserOptions: { ecmaVersion: "latest", sourceType: "module" },
            },
            linterOptions: { reportUnusedDisableDirectives: "off" },
            plugins: { threa: threaPlugin },
            rules: { [ruleId]: ["error", ...options] as Linter.RuleEntry },
          },
        ],
        { filename }
      )
      const broken = messages.find((message) => message.fatal || message.ruleId === null)
      if (broken) throw new Error(`case "${why}" did not lint: ${broken.message}`)
      return { why, flagged: messages.some((message) => message.ruleId === ruleId) }
    }
  )
  return { actual, expected: cases.map(({ why, flagged }) => ({ why, flagged })) }
}
