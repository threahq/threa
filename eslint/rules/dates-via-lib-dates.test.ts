import { expect, test } from "bun:test"
import { Linter } from "eslint"
import tsParser from "@typescript-eslint/parser"
import threaPlugin from "../threa-plugin.js"
import { lintCases, type LintCase } from "../lib/lint-cases"

const CASES: LintCase[] = [
  { code: "import { format } from 'date-fns'", flagged: true, why: "a date-fns import" },
  { code: "import { enUS } from 'date-fns/locale'", flagged: true, why: "a date-fns subpath import" },
  { code: "export { format } from 'date-fns'", flagged: true, why: "a date-fns re-export" },
  { code: "const fns = await import('date-fns')", flagged: true, why: "a dynamic date-fns import" },
  {
    code: "const f = new Intl.DateTimeFormat(undefined, { weekday: 'long' })",
    flagged: true,
    why: "an Intl.DateTimeFormat with options",
  },
  {
    code: "const f = Intl.RelativeTimeFormat('en', { numeric: 'auto' })",
    flagged: true,
    why: "an Intl.RelativeTimeFormat called without new",
  },
  {
    code: "const label = new Intl.DateTimeFormat().format(date)",
    flagged: true,
    why: "a zero-argument formatter still formats in the device locale",
  },
  { code: "const label = when.toLocaleDateString()", flagged: true, why: "toLocaleDateString on any receiver" },
  { code: "const label = when.toLocaleTimeString('en-US')", flagged: true, why: "toLocaleTimeString on any receiver" },
  { code: "const label = new Date(iso).toLocaleString()", flagged: true, why: "toLocaleString on a new Date" },
  { code: "const title = date.toLocaleString()", flagged: true, why: "toLocaleString on a date-named variable" },
  {
    code: "const title = item.createdAt.toLocaleString()",
    flagged: true,
    why: "toLocaleString on an *At member",
  },
  {
    code: "const zone = Intl.DateTimeFormat().resolvedOptions().timeZone",
    flagged: true,
    why: "the device timezone probe",
  },
  { code: "import { formatTime, deviceTimezone } from '@/lib/dates'", flagged: false, why: "the dates owner" },
  { code: "const zone = deviceTimezone()", flagged: false, why: "the owned timezone probe" },
  { code: "const label = count.toLocaleString()", flagged: false, why: "a number's toLocaleString" },
  {
    code: "const label = total.toLocaleString('en-US', { maximumFractionDigits: 2 })",
    flagged: false,
    why: "a number's toLocaleString with a locale",
  },
  {
    code: "const money = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' })",
    flagged: false,
    why: "number formatting is not date formatting",
  },
  {
    code: "const title = d.toLocaleString()",
    flagged: false,
    why: "known blind spot: a Date in a neutrally named variable escapes without type info",
  },
]

test("flags date formatting and timezone probes outside lib/dates", () => {
  const { actual, expected } = lintCases("dates-via-lib-dates", CASES, { filename: "case.tsx" })

  expect(actual).toEqual(expected)
})

test("names deviceTimezone() for the timezone probe", () => {
  const messages = new Linter().verify(
    "const zone = Intl.DateTimeFormat().resolvedOptions().timeZone",
    [
      {
        files: ["**/*.ts"],
        languageOptions: { parser: tsParser as Linter.Parser },
        plugins: { threa: threaPlugin },
        rules: { "threa/dates-via-lib-dates": "error" },
      },
    ],
    { filename: "case.ts" }
  )

  expect(messages.map(({ messageId }) => messageId)).toEqual(["deviceTimezone"])
})
