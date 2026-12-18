import { describe, expect, test } from "bun:test"
import type { AttachmentService } from "../../attachments"
import type { SandboxFile, SandboxService } from "../../sandboxes"
import { bindStreamSandbox, createRunCommandTool } from "./run-command-tool"
import type { RunCommandToolDeps, WorkspaceToolDeps } from "./tool-deps"

const toolOpts = { toolCallId: "test" }

const attachment = {
  id: "attach_1",
  filename: "../../etc/Q3 report?.csv",
  storagePath: "uploads/q3.csv",
  sizeBytes: 8,
  e2eOnly: false,
}

function setup(
  getAccessibleVia: AttachmentService["getAccessibleVia"],
  run?: RunCommandToolDeps["run"],
  threaApi = false
) {
  const sent: Parameters<RunCommandToolDeps["run"]>[0][] = []
  const workspace = {
    workspaceId: "ws_1",
    accessibleStreamIds: ["stream_1"],
    storage: { getObject: async () => Buffer.from("a,b\n1,2\n") },
    attachmentService: { getAccessibleVia },
  } as unknown as WorkspaceToolDeps
  const deps: RunCommandToolDeps = {
    threaApi,
    internet: async () => run !== undefined,
    run:
      run ??
      (async (params) => {
        sent.push(params)
        return {
          exitCode: 0,
          stdout: "",
          stderr: "",
          timedOut: false,
          truncated: false,
          replaced: null,
          contentStreamIds: [],
        }
      }),
  }
  return { tool: createRunCommandTool(workspace, deps), sent }
}

describe("run_command attachments", () => {
  test("copies an accessible attachment under its id with a path-safe filename, tainted by its stream", async () => {
    const { tool, sent } = setup(async () => ({ attachment, viaStreamIds: ["stream_1"] }) as never)

    const result = await tool.config.execute({ command: "wc -l", attachmentIds: ["attach_1"] }, toolOpts)

    expect({
      files: sent[0].files.map((f: SandboxFile) => ({ path: f.path, text: new TextDecoder().decode(f.data) })),
      contentStreamIds: sent[0].contentStreamIds,
      readableStreamIds: sent[0].readableStreamIds,
      reported: JSON.parse(result.output).files,
    }).toEqual({
      files: [{ path: "/work/attachments/attach_1/Q3 report_.csv", text: "a,b\n1,2\n" }],
      contentStreamIds: ["stream_1"],
      readableStreamIds: ["stream_1"],
      reported: ["/work/attachments/attach_1/Q3 report_.csv"],
    })
  })

  test("refuses an inaccessible attachment without running", async () => {
    const { tool, sent } = setup(async () => null)

    const result = await tool.config.execute({ command: "ls", attachmentIds: ["attach_x"] }, toolOpts)

    expect({ output: JSON.parse(result.output), runs: sent.length }).toEqual({
      output: { error: "Attachment not found or not accessible", attachmentId: "attach_x" },
      runs: 0,
    })
  })

  test("refuses a sealed attachment without running", async () => {
    const { tool, sent } = setup(
      async () => ({ attachment: { ...attachment, e2eOnly: true }, viaStreamIds: ["stream_1"] }) as never
    )

    const result = await tool.config.execute({ command: "ls", attachmentIds: ["attach_1"] }, toolOpts)

    expect({ error: JSON.parse(result.output).error, runs: sent.length }).toEqual({
      error: "Attachment not found or not accessible",
      runs: 0,
    })
  })

  test("refuses attachments over the per-call size limit before reading any", async () => {
    const { tool, sent } = setup(
      async () => ({ attachment: { ...attachment, sizeBytes: 30 * 1024 * 1024 }, viaStreamIds: ["stream_1"] }) as never
    )

    const result = await tool.config.execute({ command: "ls", attachmentIds: ["attach_1", "attach_2"] }, toolOpts)

    expect({ error: JSON.parse(result.output).error.startsWith("Attachments total"), runs: sent.length }).toEqual({
      error: true,
      runs: 0,
    })
  })
})

describe("bindStreamSandbox", () => {
  const ok = {
    exitCode: 0,
    stdout: "",
    stderr: "",
    timedOut: false,
    truncated: false,
    replaced: null,
    contentStreamIds: [],
  }

  function bind(params: {
    sealed: boolean
    sandboxInternet?: boolean
    streamToolPolicy?: ("web" | "workspace")[] | null
    invokingUserId?: string | null
    run?: SandboxService["run"]
    revokeError?: Error
  }) {
    const calls: string[] = []
    const deps = bindStreamSandbox(
      {
        service: {
          run: async (p: Parameters<SandboxService["run"]>[0]) => {
            calls.push("run")
            return (params.run ?? (async () => ok))(p)
          },
        } as SandboxService,
        workspaceSettings: { getSettings: async () => ({ sandboxInternet: params.sandboxInternet ?? false }) as never },
        sessionTokens: {
          mint: async (p) => {
            calls.push(`mint ttl=${p.ttlSec} captured=${p.capturedStreamIds.join(",")}`)
            return { session: { id: "sbx_1" } as never, value: "threa_sk_1" }
          },
          revoke: async (_ws, id) => {
            calls.push(`revoke ${id}`)
            if (params.revokeError) throw params.revokeError
            return ["stream_3"]
          },
        },
      },
      {
        workspaceId: "ws_1",
        streamId: "stream_1",
        sealed: params.sealed,
        streamToolPolicy: params.streamToolPolicy ?? null,
        personaId: "persona_1",
        sessionId: "session_1",
        invokingUserId: params.invokingUserId === undefined ? "usr_1" : params.invokingUserId,
        capturedStreamIds: ["stream_1", "stream_2"],
      }
    )
    return { deps, calls }
  }

  const params = {
    internet: false,
    readableStreamIds: ["stream_1"],
    command: "true",
    files: [],
    contentStreamIds: [],
    timeoutSec: 60,
  }

  test("withholds the sandbox on a sealed stream", () => {
    expect(bind({ sealed: true, sandboxInternet: true, streamToolPolicy: null }).deps).toBeUndefined()
  })

  test("gives the box internet only when the workspace allows it and the stream grants web", async () => {
    const cases = [
      { sandboxInternet: true, streamToolPolicy: null },
      { sandboxInternet: true, streamToolPolicy: ["workspace" as const] },
      { sandboxInternet: false, streamToolPolicy: null },
    ]
    const internet = []
    for (const c of cases) {
      const { deps } = bind({ sealed: false, ...c })
      internet.push(await deps!.internet())
    }

    expect(internet).toEqual([true, false, false])
  })

  test("mints a token when the command starts and revokes it when the command fails", async () => {
    const apis: unknown[] = []
    const { deps, calls } = bind({
      sealed: false,
      run: async (p) => {
        apis.push(await p.api!())
        throw new Error("command failed")
      },
    })

    await expect(deps!.run(params)).rejects.toThrow("command failed")
    expect({ calls, apis }).toEqual({
      calls: ["run", "mint ttl=90 captured=stream_1,stream_2", "revoke sbx_1"],
      apis: [{ token: "threa_sk_1", workspaceId: "ws_1" }],
    })
  })

  test("withholds the output when the box holds a stream the turn cannot read and the command did not read", async () => {
    const { deps } = bind({
      sealed: false,
      run: async (p) => {
        await p.api!()
        return { ...ok, stdout: "private notes", contentStreamIds: ["stream_3", "stream_9"] }
      },
    })

    await expect(deps!.run(params)).rejects.toThrow("output is withheld")
  })

  test("withholds the output when the reads it was built from cannot be retrieved", async () => {
    const { deps } = bind({
      sealed: false,
      revokeError: new Error("db down"),
      run: async (p) => {
        await p.api!()
        return { ...ok, stdout: "private notes" }
      },
    })

    await expect(deps!.run(params)).rejects.toThrow("db down")
  })
})

describe("run_command effects", () => {
  test("a command in a box with internet may have written elsewhere; one without cannot", async () => {
    const { tool } = setup(async () => null)
    const effects = (internet: boolean) =>
      tool.config.trace.effects!({ command: "true" }, { output: JSON.stringify({ exitCode: 0, internet }) })

    expect({ on: effects(true), off: effects(false) }).toEqual({ on: [{ kind: "other" }], off: [] })
  })
})

describe("run_command guardian concern", () => {
  test("should need no review without internet and be judged on data egress with it", async () => {
    const offline = setup(async () => null).tool
    const online = setup(
      async () => null,
      async () => ({}) as never
    ).tool

    expect(await offline.config.guardianConcern?.({ command: "ls" }, { ...toolOpts, messages: [] })).toBeNull()
    expect(await online.config.guardianConcern?.({ command: "ls" }, { ...toolOpts, messages: [] })).toBe("data_egress")
  })

  test("should run a call without internet when internet was off at review, even if it turned on since", async () => {
    let internetOn = false
    const sent: Parameters<RunCommandToolDeps["run"]>[0][] = []
    const workspace = {
      workspaceId: "ws_1",
      accessibleStreamIds: ["stream_1"],
      attachmentService: { getAccessibleVia: async () => null },
    } as unknown as WorkspaceToolDeps
    const tool = createRunCommandTool(workspace, {
      threaApi: false,
      internet: async () => internetOn,
      run: async (params) => {
        sent.push(params)
        return {
          exitCode: 0,
          stdout: "",
          stderr: "",
          timedOut: false,
          truncated: false,
          replaced: null,
          contentStreamIds: [],
        }
      },
    })

    await tool.config.guardianConcern?.({ command: "curl https://example.com" }, { toolCallId: "call_1", messages: [] })
    internetOn = true
    await tool.config.execute({ command: "curl https://example.com" }, { toolCallId: "call_1" })

    expect(sent.map((p) => p.internet)).toEqual([false])
  })
})
