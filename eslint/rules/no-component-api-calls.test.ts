import { expect, test } from "bun:test"
import { lintCases, type LintCase } from "../lib/lint-cases"

const CASES: LintCase[] = [
  {
    code: "import { streamsApi } from '@/api'\nexport const load = () => streamsApi.list('ws')",
    flagged: true,
    why: "an *Api client from the api barrel",
  },
  {
    code: "import { api } from '@/api/client'\nexport const load = () => api.get('/x')",
    flagged: true,
    why: "the raw api client",
  },
  {
    code: "import { postMultipartFile } from '@/api/client'\nexport const send = (f: File) => postMultipartFile('/x', f)",
    flagged: true,
    why: "a post* upload helper",
  },
  {
    code: "import { fetchAttachmentText } from '@/api/attachment-text'\nexport const copy = (url: string) => fetchAttachmentText(url)",
    flagged: true,
    why: "a fetch* reader",
  },
  {
    code: "import { searchMemos, getMemo } from '@/api'\nexport const find = () => [searchMemos({}), getMemo('m')]",
    flagged: true,
    why: "memo and search functions exported bare",
  },
  {
    code: "import { botsApi } from '../../api/bots'\nexport const load = () => botsApi.list('ws')",
    flagged: true,
    why: "a relative import of the api module",
  },
  {
    code: "import { streamsApi as streams } from '@/api'\nexport const load = () => streams.list('ws')",
    flagged: true,
    why: "an aliased import",
  },
  {
    code: "import * as Api from '@/api'\nexport const load = () => Api.streamsApi.list('ws')",
    flagged: true,
    why: "a namespace import reaching a client",
  },
  {
    code: "import { streamsApi } from '@/api'\nexport const query = { queryFn: streamsApi.list }",
    flagged: true,
    why: "a client handed over by reference",
  },
  {
    code: "import { ApiError, attachmentContentUrl, type StreamBootstrap } from '@/api'\nexport const f = (e: unknown, b: StreamBootstrap) => [e instanceof ApiError, attachmentContentUrl('w', 'a'), b]",
    flagged: false,
    why: "error classes, URL builders and inline type imports",
  },
  {
    code: "import type { streamsApi } from '@/api'\nexport type Client = typeof streamsApi",
    flagged: false,
    why: "a type-only import",
  },
  {
    code: "import * as Api from '@/api'\nexport const isApiError = (e: unknown) => e instanceof Api.ApiError",
    flagged: false,
    why: "a namespace import reaching a non-call export",
  },
  {
    code: "import { streamsApi } from '@/hooks/use-streams'\nexport const load = () => streamsApi.list('ws')",
    flagged: false,
    why: "a same-named binding from outside the api module",
  },
  {
    code: "import { streamsApi } from '@/api'\nexport function load(streamsApi: { list(): void }) { return streamsApi.list() }",
    flagged: false,
    why: "a parameter shadowing the import",
  },
]

test("flags server calls a component file makes through the api module", () => {
  const { actual, expected } = lintCases("no-component-api-calls", CASES, { filename: "case.tsx" })

  expect(actual).toEqual(expected)
})
