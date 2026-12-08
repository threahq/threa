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
  FAKE_PERMALINK,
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

test("conversations list sends the stream, cursor and limit as its query; read asks for the one id", async () => {
  const list = await memory([
    "conversations",
    "list",
    "--stream",
    "stream_1",
    "--cursor",
    "cursor_page_2",
    "--limit",
    "5",
    "--json",
  ])
  const read = await memory(["conversations", "read", "conv_1", "--json"])

  expect({ exitCodes: [list.exitCode, read.exitCode], requests: fake.requests }).toEqual({
    exitCodes: [0, 0],
    requests: [
      {
        method: "GET",
        path: "/api/v1/workspaces/ws_mem/conversations?stream=stream_1&cursor=cursor_page_2&limit=5",
        body: undefined,
      },
      { method: "GET", path: "/api/v1/workspaces/ws_mem/conversations/conv_1", body: undefined },
    ],
  })
})

test("conversations list renders each conversation with its channel and topic, then the next cursor; read renders each message with its permalink", async () => {
  const lines = async (argv: string[]) =>
    (await memory(argv)).stdout
      .trimEnd()
      .split("\n")
      .map((line) => line.replaceAll(/\d{4}-\d{2}-\d{2} \d{2}:\d{2}/g, "T"))

  expect({
    list: await lines(["conversations", "list"]),
    read: await lines(["conversations", "read", "conv_1"]),
  }).toEqual({
    list: [
      "conv_2  active  1 msgs  T  general › thread",
      "  Partners first",
      "conv_1  active  2 msgs  T  general",
      "  Launch date",
      "… more (--cursor cursor_page_2)",
    ],
    read: [
      "conv_1  active  3 msgs  T  general",
      "  Launch date",
      "messages (the first 2 of 3):",
      "  [T] Synthetic Ada: Synthetic launch moves to the second week of March",
      `    ${FAKE_PERMALINK}`,
      "  [T] Synthetic Bea: Agreed",
    ],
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

test("messages renders each hit once with its author, channel, topic and permalink, then the memos", async () => {
  const lines = async (argv: string[]) =>
    (await memory(argv)).stdout
      .trimEnd()
      .split("\n")
      .map((line) => line.replaceAll(/\d{4}-\d{2}-\d{2} \d{2}:\d{2}/g, "T"))
  const hits = [
    "msg_1  T  general  Synthetic Ada",
    "  Synthetic launch moves to the second week of March",
    "  conversation conv_1: Launch date",
    `  ${FAKE_PERMALINK}`,
    "msg_3  T  general › thread  Synthetic Bea",
    "  Partners hear about the move first",
    "memos:",
    "memo_1  decision  T  general",
    "  Launch moves to March — The synthetic launch moves to the second week of March.",
  ]

  expect({ applied: await lines(["messages", "launch"]), spent: await lines(["messages", "spent"]) }).toEqual({
    applied: hits,
    spent: [
      "keyword only: the AI budget for today is spent, so nothing was matched by meaning",
      "refine not applied, the list is unrefined",
      ...hits,
    ],
  })
})

test("search and list send the filters and never the streams filter; list sends no query", async () => {
  await memory([
    "search",
    "launch",
    "--knowledge-type",
    "decision",
    "--knowledge-type",
    "action_item",
    "--memo-type",
    "conversation",
    "--tag",
    "launch",
    "--after",
    "2026-03-01T00:00:00Z",
    "--before",
    "2026-04-01T00:00:00Z",
    "--limit",
    "5",
    "--exact",
  ])
  await memory(["list", "--limit", "3"])

  expect(fake.requests.map(({ method, path, body }) => ({ method, path, body }))).toEqual([
    {
      method: "POST",
      path: "/api/v1/workspaces/ws_mem/memos/search",
      body: {
        query: "launch",
        exact: true,
        memoType: ["conversation"],
        knowledgeType: ["decision", "action_item"],
        tags: ["launch"],
        before: "2026-04-01T00:00:00.000Z",
        after: "2026-03-01T00:00:00.000Z",
        limit: 5,
      },
    },
    { method: "POST", path: "/api/v1/workspaces/ws_mem/memos/search", body: { limit: 3 } },
  ])
})

test("--mine asks /me for the caller and filters on that owner, from both bins", async () => {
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
    bodies: searches.map((request) => request.body),
  }).toEqual({
    exits: [0, 0, 0, 0],
    meCalls: 4,
    bodies: [
      { ownerUserId: "usr_ada" },
      { query: "launch", ownerUserId: "usr_ada" },
      { ownerUserId: "usr_ada" },
      { ownerUserId: "usr_ada" },
    ],
  })
})

test("an action item shows its owner and due date as text, and their id and ISO date in --json", async () => {
  const threaConfig = { ...fake.config, output: "text" as const }
  const masked = (result: { stdout: string }) =>
    result.stdout
      .trimEnd()
      .split("\n")
      .map((line) => line.replaceAll(/\d{4}-\d{2}-\d{2} \d{2}:\d{2}/g, "T"))
  const owed = "  Ada sends the launch brief — Synthetic Ada sends the launch brief to the partners."

  const results = {
    memoryList: masked(await memory(["list", "--mine"])),
    threaList: masked(await runThrea(["memos", "list", "--mine"], { config: threaConfig })),
    memoryGet: masked(await memory(["get", "memo_owed"])).slice(0, 2),
    memoryRecall: masked(await memory(["recall", "launch"])).slice(2),
    json: (jsonOut(await memory(["list", "--mine", "--json"])) as { data: Array<{ memo: unknown }> }).data[0],
    decision: masked(await memory(["list"]))[0],
  }

  expect(results).toEqual({
    memoryList: ["memo_owed  action_item  T  general  owner: Synthetic Ada  due: T", owed],
    threaList: ["memo_owed  action_item  T  general  owner: Synthetic Ada  due: T", owed],
    memoryGet: ["memo_owed  action_item  T  general  owner: Synthetic Ada  due: T", owed],
    memoryRecall: ["memo_owed  action_item  T  owner: Synthetic Ada  due: T", owed],
    json: expect.objectContaining({
      memo: expect.objectContaining({ ownerUserId: "usr_ada", dueAt: "2026-03-13T22:59:59.000Z" }),
      owner: { id: "usr_ada", name: "Synthetic Ada" },
    }),
    decision: "memo_1  decision  T  general",
  })
})

test("date-only and offset dates go out as UTC instants from both bins", async () => {
  const threaConfig = { ...fake.config, output: "text" as const }
  const dates = ["--after", "2026-03-01", "--before", "2026-04-01T00:00:00+01:00"]
  const exits = [
    (await memory(["list", ...dates])).exitCode,
    (await runThrea(["search", "--what", "memos", ...dates], { config: threaConfig })).exitCode,
  ]

  const instants = { after: "2026-03-01T00:00:00.000Z", before: "2026-03-31T23:00:00.000Z" }
  expect({ exits, bodies: fake.requests.map((request) => request.body) }).toEqual({
    exits: [0, 0],
    bodies: [instants, instants],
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

test("get renders the memo and each source message, with the permalink where it has one", async () => {
  const result = await memory(["get", "memo_1"])

  const lines = result.stdout.trimEnd().split("\n")
  expect({
    exitCode: result.exitCode,
    lines: lines.map((line) => line.replace(/\d{4}-\d{2}-\d{2} \d{2}:\d{2}/, "T")),
  }).toEqual({
    exitCode: 0,
    lines: [
      "memo_1  decision  T  general",
      "  Launch moves to March — The synthetic launch moves to the second week of March.",
      "  msg_1  T  general  Synthetic Ada",
      "    Synthetic launch moves to the second week of March",
      `    ${FAKE_PERMALINK}`,
      "  msg_2  T  general  Synthetic Bea",
      "    Agreed",
    ],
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

test("a missing memo or conversation is exit 1 with the service's code on stderr", async () => {
  const failureOf = async (argv: string[]) => {
    const result = await memory(argv)
    return {
      exitCode: result.exitCode,
      stdout: result.stdout,
      code: (JSON.parse(result.stderr) as { code: string }).code,
    }
  }

  expect({
    memo: await failureOf(["get", "memo_missing", "--json"]),
    conversation: await failureOf(["conversations", "read", "conv_missing"]),
  }).toEqual({
    memo: { exitCode: 1, stdout: "", code: "NOT_FOUND" },
    conversation: { exitCode: 1, stdout: "", code: "NOT_FOUND" },
  })
})

test("errors name the Memory API and a 404 carries no key-scope hint, since memory keys have no scopes", async () => {
  const stderrOf = async (argv: string[]) => JSON.parse((await memory(argv)).stderr) as Record<string, unknown>

  expect({
    missing: await stderrOf(["get", "memo_missing", "--json"]),
    unavailable: await stderrOf(["get", "memo_unavailable", "--json"]),
  }).toEqual({
    missing: { code: "NOT_FOUND", message: "Memo not found" },
    unavailable: { code: "HTTP_502", message: "Memory API 502 Bad Gateway" },
  })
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

test("channels lists state, kind, name or members and the external marker; --off and --on filter, as text and --json", async () => {
  const lines = async (argv: string[]) => (await memory(argv)).stdout.trimEnd().split("\n")

  expect({
    all: await lines(["channels"]),
    off: await lines(["channels", "--off"]),
    onJson: jsonOut(await memory(["channels", "--on", "--json"])),
    allJson: jsonOut(await memory(["channels", "--json"])),
  }).toEqual({
    all: [
      "stream_general  on  channel  #general",
      "stream_partners  off  channel  #partners  external",
      "stream_launch_a  on  channel  #launch",
      "stream_launch_b  off  channel  #launch",
      "stream_dm  on  dm  Synthetic Bea",
      "stream_lookalike  on  channel  #stream_general",
    ],
    off: ["stream_partners  off  channel  #partners  external", "stream_launch_b  off  channel  #launch"],
    onJson: { data: [FAKE_CHANNELS[0], FAKE_CHANNELS[2], FAKE_CHANNELS[4], FAKE_CHANNELS[5]] },
    allJson: { data: FAKE_CHANNELS },
  })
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

test("an id names its own channel even when another channel carries that id as its name", async () => {
  const byId = await memory(["channels", "off", "stream_general"])
  const byName = await memory(["channels", "off", "#stream_general"])

  expect({
    exitCodes: [byId.exitCode, byName.exitCode],
    patched: fake.requests.filter((request) => request.method === "PATCH").map((request) => request.path),
  }).toEqual({
    exitCodes: [0, 0],
    patched: [
      "/api/v1/workspaces/ws_mem/channels/stream_general",
      "/api/v1/workspaces/ws_mem/channels/stream_lookalike",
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

test("mcp serve signals serve mode without a request; --help lists exactly the eleven commands", async () => {
  const serve = await memory(["mcp", "serve"])
  const help = await memory(["--help"])

  const commands = help.stdout
    .split("Commands:\n")[1]!
    .split("\n\n")[0]!
    .split("\n")
    .map((line) => line.trim().split(/\s+/)[0])
  expect({ serve: serve.serve, requests: fake.requests, commands }).toEqual({
    serve: true,
    requests: [],
    commands: [
      "search",
      "list",
      "get",
      "recall",
      "messages",
      "conversations",
      "whoami",
      "channels",
      "skill",
      "mcp",
      "connect",
    ],
  })
})
