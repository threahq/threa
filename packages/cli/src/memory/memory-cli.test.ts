import { afterAll, afterEach, beforeAll, expect, mock, test } from "bun:test"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { run as runThrea } from "../cli"
import { run } from "../memory-cli"
import { ISO_INSTANT_FORMAT } from "../ops"
import {
  FAKE_CHANNELS,
  FAKE_CONVERSATION_DETAIL,
  FAKE_CONVERSATIONS,
  FAKE_DETAIL,
  FAKE_MESSAGE_SEARCH,
  FAKE_RECALL,
  FAKE_SEARCH_RESULT,
  startFakeMemoryService,
} from "./fake-service"

let fake: ReturnType<typeof startFakeMemoryService>

beforeAll(() => {
  // Earlier files in the same run leave a reset spy on global fetch; these tests talk to a real server.
  mock.restore()
  fake = startFakeMemoryService()
})

afterAll(async () => {
  await fake.stop()
})

afterEach(() => {
  fake.requests.length = 0
})

const memory = (argv: string[]) => run(argv, { config: fake.config })

const jsonOut = (result: { stdout: string }) => JSON.parse(result.stdout) as unknown

test("every verb answers --json with the service's response unchanged, exit 0", async () => {
  const results = {
    whoami: await memory(["whoami", "--json"]),
    search: await memory(["search", "launch", "date", "--json"]),
    list: await memory(["list", "--json"]),
    get: await memory(["get", "memo_1", "--json"]),
    recall: await memory(["recall", "when", "is", "the", "launch?", "--json"]),
    messages: await memory(["messages", "launch", "--json"]),
    conversationsList: await memory(["conversations", "list", "--json"]),
    conversationsRead: await memory(["conversations", "read", "conv_1", "-o", "json"]),
  }

  expect(
    Object.fromEntries(
      Object.entries(results).map(([verb, result]) => [verb, { exitCode: result.exitCode, payload: jsonOut(result) }])
    )
  ).toEqual({
    whoami: {
      exitCode: 0,
      payload: {
        principal: { kind: "user", workspaceId: "ws_mem", userId: "usr_ada" },
        declaredPrincipal: null,
        baseUrl: fake.config.baseUrl,
        workspaceId: "ws_mem",
      },
    },
    search: { exitCode: 0, payload: { data: [FAKE_SEARCH_RESULT] } },
    list: { exitCode: 0, payload: { data: [FAKE_SEARCH_RESULT] } },
    get: { exitCode: 0, payload: { data: FAKE_DETAIL } },
    recall: { exitCode: 0, payload: FAKE_RECALL },
    messages: { exitCode: 0, payload: FAKE_MESSAGE_SEARCH },
    conversationsList: { exitCode: 0, payload: FAKE_CONVERSATIONS },
    conversationsRead: { exitCode: 0, payload: { data: FAKE_CONVERSATION_DETAIL } },
  })
})

test("messages sends the query and every flag to /search, dates as UTC instants", async () => {
  const result = await memory([
    "messages",
    "launch",
    "date",
    "--phrase",
    "second week",
    "--from",
    "usr_ada",
    "--type",
    "channel",
    "--type",
    "thread",
    "--after",
    "2026-03-01",
    "--before",
    "2026-04-01T00:00:00+01:00",
    "--exact",
    "--deep",
    "--refine",
    "only the final decision",
    "--refine",
    "drop the partners",
    "--limit",
    "5",
  ])

  expect({ exitCode: result.exitCode, requests: fake.requests }).toEqual({
    exitCode: 0,
    requests: [
      {
        method: "POST",
        path: "/api/v1/workspaces/ws_mem/search",
        body: {
          query: "launch date",
          phrases: ["second week"],
          from: "usr_ada",
          type: ["channel", "thread"],
          before: "2026-03-31T23:00:00.000Z",
          after: "2026-03-01T00:00:00.000Z",
          exact: true,
          limit: 5,
          deep: true,
          refine: ["only the final decision", "drop the partners"],
        },
      },
    ],
  })
})

test("should ask /me for the caller and filter on that owner under the owner-filter API version when --mine is given, from both bins", async () => {
  const threaConfig = { ...fake.config, output: "text" as const }
  const exits = [
    (await memory(["list", "--mine"])).exitCode,
    (await memory(["search", "launch", "--mine"])).exitCode,
    (await runThrea(["memos", "list", "--mine"], { config: threaConfig })).exitCode,
    (await runThrea(["search", "--what", "memos", "--mine"], { config: threaConfig })).exitCode,
  ]

  const searches = fake.requests.filter((request) => request.path.endsWith("/memos/search"))
  expect({
    exits,
    meCalls: fake.requests.filter((request) => request.path.endsWith("/me")).length,
    searches: searches.map(({ body, threaVersion }) => ({ body, threaVersion })),
  }).toEqual({
    exits: [0, 0, 0, 0],
    meCalls: 4,
    searches: [
      { body: { ownerUserId: "usr_ada" }, threaVersion: "2026-12-06" },
      { body: { query: "launch", ownerUserId: "usr_ada" }, threaVersion: "2026-12-06" },
      { body: { ownerUserId: "usr_ada" }, threaVersion: "2026-12-06" },
      { body: { ownerUserId: "usr_ada" }, threaVersion: "2026-12-06" },
    ],
  })
})

test("a bad date or a limit outside 1-100 is exit 2 naming the flag, from both bins, before any request", async () => {
  const threaConfig = { ...fake.config, output: "text" as const }
  const outcome = (result: { exitCode: number; stderr: string }) => {
    const error = JSON.parse(result.stderr) as { code: string; message: string }
    return { exitCode: result.exitCode, code: error.code, message: error.message }
  }

  const results = {
    unparseable: outcome(await memory(["list", "--after", "March 1 2026"])),
    rolledOver: outcome(await memory(["search", "x", "--before", "2026-02-31"])),
    noOffset: outcome(await memory(["list", "--after", "2026-03-01T09:00:00"])),
    overLimit: outcome(await memory(["list", "--limit", "101"])),
    threaSearch: outcome(
      await runThrea(["search", "--what", "memos", "--after", "yesterday"], { config: threaConfig })
    ),
    threaList: outcome(await runThrea(["memos", "list", "--limit", "101"], { config: threaConfig })),
  }

  const badDate = (flag: string, value: string) => ({
    exitCode: 2,
    code: "USAGE",
    message: `--${flag} must be ${ISO_INSTANT_FORMAT}, got "${value}"`,
  })
  const badLimit = { exitCode: 2, code: "USAGE", message: '--limit must be an integer from 1 to 100, got "101"' }
  expect({ results, requests: fake.requests }).toEqual({
    results: {
      unparseable: badDate("after", "March 1 2026"),
      rolledOver: badDate("before", "2026-02-31"),
      noOffset: badDate("after", "2026-03-01T09:00:00"),
      overLimit: badLimit,
      threaSearch: badDate("after", "yesterday"),
      threaList: badLimit,
    },
    requests: [],
  })
})

test("get of a superseded memo names its status and the memo that replaced it, from both bins", async () => {
  const fromMemory = await memory(["get", "memo_0"])
  const fromThrea = await runThrea(["memos", "get", "memo_0"], { config: { ...fake.config, output: "text" } })

  expect({
    exitCode: fromMemory.exitCode,
    lines: fromMemory.stdout
      .trimEnd()
      .split("\n")
      .map((line) => line.replace(/\d{4}-\d{2}-\d{2} \d{2}:\d{2}/, "T")),
    threaMatches: fromThrea.stdout === fromMemory.stdout,
  }).toEqual({
    exitCode: 0,
    lines: [
      "memo_0  decision  superseded  T  general",
      "  Launch in February — The synthetic launch moves to the second week of March.",
      "  successor: memo_1",
    ],
    threaMatches: true,
  })
})

test("threa memos and the memory bin print the same text for get, search and recall", async () => {
  const threaConfig = { ...fake.config, output: "text" as const }
  const pairs = [
    [
      ["get", "memo_1"],
      ["memos", "get", "memo_1"],
    ],
    [["list"], ["memos", "list"]],
    [
      ["recall", "launch"],
      ["memos", "recall", "launch"],
    ],
  ]
  for (const [memoryArgv, threaArgv] of pairs) {
    const fromMemory = await memory(memoryArgv!)
    const fromThrea = await runThrea(threaArgv!, { config: threaConfig })
    expect({ argv: threaArgv, stdout: fromThrea.stdout }).toEqual({ argv: threaArgv, stdout: fromMemory.stdout })
  }
})

test("missing config is exit 2 naming each missing setting, before any request", async () => {
  const saved = { ...process.env }
  const home = mkdtempSync(join(tmpdir(), "memory-cli-home-"))
  try {
    delete process.env.MEMORY_API_KEY
    delete process.env.MEMORY_WORKSPACE_ID
    delete process.env.MEMORY_CONFIG
    process.env.HOME = home
    process.env.MEMORY_BASE_URL = fake.config.baseUrl

    const result = await run(["search", "launch"])

    const error = JSON.parse(result.stderr) as { code: string; message: string }
    expect({ exitCode: result.exitCode, code: error.code, message: error.message, requests: fake.requests }).toEqual({
      exitCode: 2,
      code: "CONFIG",
      message: "[memory] Missing required config: MEMORY_API_KEY, MEMORY_WORKSPACE_ID.",
      requests: [],
    })
  } finally {
    process.env = saved
    rmSync(home, { recursive: true, force: true })
  }
})

test("usage errors are exit 2: search or messages without a query, list with one, an unknown verb, a bad type", async () => {
  const exits = await Promise.all(
    [
      ["search"],
      ["messages"],
      ["list", "launch"],
      ["streams", "list"],
      ["search", "x", "--knowledge-type", "rumour"],
      ["messages", "x", "--type", "room"],
      ["get"],
      ["conversations"],
      ["conversations", "read"],
      ["conversations", "read", "conv_1", "--stream", "stream_1"],
      ["conversations", "list", "--limit", "0"],
    ].map(async (argv) => {
      const result = await memory(argv)
      return { argv, exitCode: result.exitCode, code: (JSON.parse(result.stderr) as { code: string }).code }
    })
  )

  expect({ exits, requests: fake.requests }).toEqual({
    exits: [
      { argv: ["search"], exitCode: 2, code: "USAGE" },
      { argv: ["messages"], exitCode: 2, code: "USAGE" },
      { argv: ["list", "launch"], exitCode: 2, code: "USAGE" },
      { argv: ["streams", "list"], exitCode: 2, code: "UNKNOWN_COMMAND" },
      { argv: ["search", "x", "--knowledge-type", "rumour"], exitCode: 2, code: "USAGE" },
      { argv: ["messages", "x", "--type", "room"], exitCode: 2, code: "USAGE" },
      { argv: ["get"], exitCode: 2, code: "USAGE" },
      { argv: ["conversations"], exitCode: 2, code: "USAGE" },
      { argv: ["conversations", "read"], exitCode: 2, code: "USAGE" },
      { argv: ["conversations", "read", "conv_1", "--stream", "stream_1"], exitCode: 2, code: "USAGE" },
      { argv: ["conversations", "list", "--limit", "0"], exitCode: 2, code: "USAGE" },
    ],
    requests: [],
  })
})

test("both bins write a get --json larger than a pipe buffer to a pipe in full", async () => {
  const home = mkdtempSync(join(tmpdir(), "memory-cli-pipe-"))
  const { THREA_CONFIG: _threaConfig, MEMORY_CONFIG: _memoryConfig, ...inherited } = process.env
  const env = {
    ...inherited,
    HOME: home,
    MEMORY_BASE_URL: fake.config.baseUrl,
    MEMORY_API_KEY: fake.config.apiKey,
    MEMORY_WORKSPACE_ID: fake.config.workspaceId,
    THREA_BASE_URL: fake.config.baseUrl,
    THREA_API_KEY: fake.config.apiKey,
    THREA_WORKSPACE_ID: fake.config.workspaceId,
  }
  const piped = async (bin: string, argv: string[]) => {
    // Through `cat`: a shell pipe holds 64 KiB, which Bun's own stdout pipe would hide.
    const proc = Bun.spawn(
      ["sh", "-c", '"$@" | cat', "sh", process.execPath, join(import.meta.dir, "..", bin), ...argv],
      {
        env,
        stdout: "pipe",
        stderr: "pipe",
      }
    )
    const stdout = await new Response(proc.stdout).text()
    return { exitCode: await proc.exited, stdout }
  }
  try {
    const expected = { exitCode: 0, stdout: (await memory(["get", "memo_large", "--json"])).stdout }

    expect({
      memory: await piped("memory-cli.ts", ["get", "memo_large", "--json"]),
      threa: await piped("cli.ts", ["memos", "get", "memo_large", "--json"]),
    }).toEqual({ memory: expected, threa: expected })
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
})

test("channels on and off switch one channel found by id, by name, or by #name", async () => {
  const results = [
    await memory(["channels", "on", "stream_partners"]),
    await memory(["channels", "off", "general"]),
    await memory(["channels", "off", "#general", "--json"]),
  ]

  expect({
    results: results.map((result) => ({ exitCode: result.exitCode, stdout: result.stdout.trimEnd() })),
    patches: fake.requests.filter((request) => request.method === "PATCH"),
  }).toEqual({
    results: [
      { exitCode: 0, stdout: "stream_partners  on  channel  #partners  external" },
      { exitCode: 0, stdout: "stream_general  off  channel  #general" },
      {
        exitCode: 0,
        stdout: JSON.stringify({ data: { ...FAKE_CHANNELS[0], memoryMode: "off" } }, null, 2),
      },
    ],
    patches: [
      { method: "PATCH", path: "/api/v1/workspaces/ws_mem/channels/stream_partners", body: { memoryMode: "auto" } },
      { method: "PATCH", path: "/api/v1/workspaces/ws_mem/channels/stream_general", body: { memoryMode: "off" } },
      { method: "PATCH", path: "/api/v1/workspaces/ws_mem/channels/stream_general", body: { memoryMode: "off" } },
    ],
  })
})

test("a channel name matching two channels is exit 2 listing both ids; no match is exit 1; neither switches", async () => {
  const ambiguous = await memory(["channels", "off", "#launch"])
  const unknown = await memory(["channels", "on", "#nowhere"])

  expect({
    ambiguous: { exitCode: ambiguous.exitCode, stderr: JSON.parse(ambiguous.stderr) as unknown },
    unknown: { exitCode: unknown.exitCode, stderr: JSON.parse(unknown.stderr) as unknown },
    patches: fake.requests.filter((request) => request.method === "PATCH"),
  }).toEqual({
    ambiguous: {
      exitCode: 2,
      stderr: {
        code: "USAGE",
        message: '"#launch" names 2 channels; pass one of their ids',
        hint: "stream_launch_a  on  channel  #launch\nstream_launch_b  off  channel  #launch",
      },
    },
    unknown: {
      exitCode: 1,
      stderr: { code: "UNRESOLVED_REF", message: 'no channel you can see is named or has the id "#nowhere"' },
    },
    patches: [],
  })
})
