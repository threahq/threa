import { expect, test } from "bun:test"
import { lintCases, type LintCase } from "../lib/lint-cases"

const SONNER = "import { toast } from 'sonner'\n"

const CASES: LintCase[] = [
  { code: `${SONNER}toast.success('Saved')`, flagged: true, why: "toast.success" },
  {
    code: "import { toast as notify } from 'sonner'\nnotify.success('Saved')",
    flagged: true,
    why: "toast.success under a local alias",
  },
  {
    code: "import { toast } from '@/lib/sonner-module'\ntoast.success('Saved')",
    flagged: true,
    why: "toast.success through the spy-able re-export",
  },
  {
    code: "import * as sonner from 'sonner'\nsonner.toast.success('Saved')",
    flagged: true,
    why: "toast.success through a namespace import",
  },
  {
    code: `${SONNER}toast\n  .success('Saved')`,
    flagged: true,
    why: "a .success split across lines",
  },
  {
    code: `${SONNER}toast.promise(save(), { loading: 'Saving', success: 'Saved', error: 'Failed' })`,
    flagged: true,
    why: "toast.promise with a success message",
  },
  {
    code: `${SONNER}toast.promise(save(), options)`,
    flagged: true,
    why: "toast.promise with options the rule cannot see",
  },
  { code: `${SONNER}toast('Saved')`, flagged: true, why: "a bare toast() without an action" },
  {
    code: `${SONNER}toast('Saved', { description: 'All good' })`,
    flagged: true,
    why: "a bare toast() whose options carry no action",
  },
  {
    code: `${SONNER}toast.success('Saved')\n// INV-63-allow: below\ntoast.success('Copied')`,
    flagged: true,
    why: "a marker covers only the line after it",
  },
  {
    code: `${SONNER}toast.success('Copied') // INV-63-allow: clipboard copy from a closing menu\ntoast.success('Saved')`,
    flagged: true,
    why: "a trailing marker never covers the next line",
  },
  {
    code: `${SONNER}toast.success('Copied') // INV-63-allow: clipboard copy from a closing menu`,
    flagged: false,
    why: "a trailing justification",
  },
  {
    code: `${SONNER}// INV-63-allow: keyboard shortcut has no anchor\ntoast.success('Copied')`,
    flagged: false,
    why: "a justification on the preceding line",
  },
  {
    code: `${SONNER}toast('A new version is ready', { ...options, action: { label: 'Reload', onClick: reload } })`,
    flagged: false,
    why: "a bare toast() with an action needs attention",
  },
  { code: `${SONNER}toast.error('Failed')`, flagged: false, why: "an error toast" },
  {
    code: `${SONNER}toast.promise(save(), { loading: 'Saving', error: 'Failed' })`,
    flagged: false,
    why: "toast.promise without success",
  },
  { code: `${SONNER}toast.dismiss(id)`, flagged: false, why: "dismissing a toast" },
  { code: "const toast = { success() {} }\ntoast.success('x')", flagged: false, why: "a local object named toast" },
]

test("flags success-styled sonner toasts without an INV-63-allow justification", () => {
  const { actual, expected } = lintCases("no-success-toast", CASES)

  expect(actual).toEqual(expected)
})
