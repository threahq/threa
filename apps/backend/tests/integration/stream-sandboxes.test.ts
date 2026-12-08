import { beforeAll, describe, expect, test } from "bun:test"
import type { Pool } from "pg"
import { setupTestDatabase } from "./setup"
import {
  SandboxService,
  SandboxSessionTokenService,
  StreamSandboxRepository,
  type SandboxExecOptions,
  type SandboxExecResult,
  type SandboxFile,
  type SandboxRunner,
} from "../../src/features/sandboxes"
import { streamId, workspaceId } from "../../src/lib/id"
import { createModelRegistry } from "@threahq/agent-runtime"
import type { ToolPrivacyPolicy } from "@threahq/types"
import { WorkspaceSettingsService } from "../../src/features/workspace-settings"
import { bindStreamSandbox, createRunCommandTool, type WorkspaceToolDeps } from "../../src/features/agents/tools"

class FakeRunner implements SandboxRunner {
  readonly live = new Set<string>()
  readonly created: Array<{ id: string; internet: boolean }> = []
  readonly destroyed: string[] = []
  readonly ran: Array<{ sandboxId: string; command: string }> = []
  readonly written: Array<{ sandboxId: string; path: string }> = []
  private next = 0
  /** Runs inside `exec`, while the command would be running. */
  duringExec: ((options: SandboxExecOptions) => Promise<void>) | null = null
  /** Runs inside `create`, after the box exists but before the service binds it. */
  beforeCreateReturns: (() => Promise<void>) | null = null

  constructor(readonly kind = "fake") {}

  async create(params: { internet: boolean }): Promise<string> {
    const id = `${this.kind}-${++this.next}`
    this.live.add(id)
    this.created.push({ id, internet: params.internet })
    const hook = this.beforeCreateReturns
    this.beforeCreateReturns = null
    await hook?.()
    return id
  }

  async alive(sandboxId: string): Promise<boolean> {
    return this.live.has(sandboxId)
  }

  async writeFiles(sandboxId: string, files: SandboxFile[]): Promise<void> {
    for (const file of files) this.written.push({ sandboxId, path: file.path })
  }

  async exec(sandboxId: string, command: string, options: SandboxExecOptions): Promise<SandboxExecResult> {
    if (!this.live.has(sandboxId)) throw new Error(`exec on a missing box ${sandboxId}`)
    this.ran.push({ sandboxId, command })
    await this.duringExec?.(options)
    return { stdout: "ok\n", stderr: "", exitCode: 0, timedOut: false, truncated: false }
  }

  async destroy(sandboxId: string): Promise<void> {
    this.live.delete(sandboxId)
    this.destroyed.push(sandboxId)
  }
}

function target() {
  return { workspaceId: workspaceId(), streamId: streamId() }
}

describe("SandboxService", () => {
  let pool: Pool

  beforeAll(async () => {
    pool = await setupTestDatabase()
  })

  function run(
    service: SandboxService,
    at: { workspaceId: string; streamId: string },
    internet = false,
    reach: { readableStreamIds?: string[]; contentStreamIds?: string[] } = {}
  ) {
    return service.run({
      ...at,
      internet,
      readableStreamIds: reach.readableStreamIds ?? [at.streamId],
      contentStreamIds: reach.contentStreamIds ?? [],
      command: "echo ok",
      files: [],
      timeoutSec: 5,
    })
  }

  test("a stream keeps its sandbox between runs", async () => {
    const runner = new FakeRunner()
    const service = new SandboxService({ pool, runner })
    const at = target()

    const first = await run(service, at)
    const second = await run(service, at)
    const row = await StreamSandboxRepository.find(pool, at.workspaceId, at.streamId)

    expect({
      replaced: [first.replaced, second.replaced],
      stdout: second.stdout,
      created: runner.created,
      ran: runner.ran.map((r) => r.sandboxId),
      row: row && { sandboxId: row.sandboxId, runner: row.runner, internet: row.internet },
    }).toEqual({
      replaced: [null, null],
      stdout: "ok\n",
      created: [{ id: "fake-1", internet: false }],
      ran: ["fake-1", "fake-1"],
      row: { sandboxId: "fake-1", runner: "fake", internet: false },
    })
  })

  test("a box that is gone is replaced, and the run says so", async () => {
    const runner = new FakeRunner()
    const service = new SandboxService({ pool, runner })
    const at = target()

    await run(service, at)
    runner.live.delete("fake-1")
    const result = await run(service, at)
    const row = await StreamSandboxRepository.find(pool, at.workspaceId, at.streamId)

    expect({ replaced: result.replaced, bound: row?.sandboxId, ranIn: runner.ran.at(-1)?.sandboxId }).toEqual({
      replaced: "expired",
      bound: "fake-2",
      ranIn: "fake-2",
    })
  })

  test("two first runs racing end up in one box, and the loser's box is removed", async () => {
    const runner = new FakeRunner()
    const service = new SandboxService({ pool, runner })
    const at = target()

    // Another replica, its lease expired, binds while this run is still creating its box.
    runner.beforeCreateReturns = async () => {
      runner.live.add("other-1")
      await StreamSandboxRepository.insertIfAbsent(pool, {
        ...at,
        internet: false,
        sandboxId: "other-1",
        runner: "fake",
      })
    }
    const result = await run(service, at)
    const row = await StreamSandboxRepository.find(pool, at.workspaceId, at.streamId)

    expect({
      replaced: result.replaced,
      bound: row?.sandboxId,
      destroyed: runner.destroyed,
      ran: runner.ran.map((r) => r.sandboxId),
    }).toEqual({
      replaced: null,
      bound: "other-1",
      destroyed: ["fake-1"],
      ran: ["other-1"],
    })
  })

  test("a turn that cannot read everything the box holds gets a fresh box, and the old one is removed", async () => {
    const runner = new FakeRunner()
    const service = new SandboxService({ pool, runner })
    const at = target()
    const secret = streamId()

    await run(service, at, false, { readableStreamIds: [at.streamId, secret], contentStreamIds: [secret] })
    const narrower = await run(service, at, false)
    const row = await StreamSandboxRepository.find(pool, at.workspaceId, at.streamId)

    expect({
      replaced: narrower.replaced,
      destroyed: runner.destroyed,
      ranIn: runner.ran.at(-1)?.sandboxId,
      content: row?.contentStreamIds,
    }).toEqual({ replaced: "access_changed", destroyed: ["fake-1"], ranIn: "fake-2", content: [] })
  })

  test("a wider turn's run waits for a narrower turn's command, so its content never lands while that command runs", async () => {
    const runner = new FakeRunner()
    const service = new SandboxService({ pool, runner })
    const at = target()
    const secret = streamId()
    const seen: string[][] = []
    let wider: Promise<unknown> = Promise.resolve()
    runner.duringExec = async () => {
      runner.duringExec = null
      wider = run(service, at, false, { readableStreamIds: [at.streamId, secret], contentStreamIds: [secret] })
      await new Promise((resolve) => setTimeout(resolve, 600))
      const row = await StreamSandboxRepository.find(pool, at.workspaceId, at.streamId)
      seen.push(row?.contentStreamIds ?? [])
    }

    const narrower = await run(service, at)
    await wider

    expect({ seen, narrower: narrower.contentStreamIds, ran: runner.ran.map((r) => r.sandboxId) }).toEqual({
      seen: [[]],
      narrower: [],
      ran: ["fake-1", "fake-1"],
    })
  })

  test("a command whose box was replaced while it ran has its output withheld", async () => {
    const runner = new FakeRunner()
    const service = new SandboxService({ pool, runner })
    const at = target()
    runner.duringExec = async () => {
      await StreamSandboxRepository.replace(pool, {
        ...at,
        internet: false,
        sandboxId: "other-1",
        runner: "fake",
        expectedSandboxId: "fake-1",
      })
    }

    await expect(run(service, at)).rejects.toThrow("output is withheld")
  })
})

describe("run_command", () => {
  let pool: Pool
  let workspaceSettings: WorkspaceSettingsService
  let sessionTokens: SandboxSessionTokenService

  beforeAll(async () => {
    pool = await setupTestDatabase()
    workspaceSettings = new WorkspaceSettingsService(pool, createModelRegistry())
    sessionTokens = new SandboxSessionTokenService({ pool })
  })

  function commandTool(
    runner: FakeRunner,
    at: { workspaceId: string; streamId: string },
    policy: ToolPrivacyPolicy,
    invokingUserId: string | null = null
  ) {
    const service = new SandboxService({ pool, runner })
    const workspace = { db: pool, workspaceId: at.workspaceId, accessibleStreamIds: [at.streamId] } as WorkspaceToolDeps
    return createRunCommandTool(
      workspace,
      bindStreamSandbox(
        { service, workspaceSettings, sessionTokens },
        {
          ...at,
          sealed: false,
          streamToolPolicy: policy,
          personaId: "persona_ariadne",
          sessionId: "session_1",
          invokingUserId,
          capturedStreamIds: [at.streamId],
        }
      )!
    )
  }

  async function runCommand(tool: ReturnType<typeof commandTool>) {
    const input = { command: "echo ok" }
    const result = await tool.config.execute(input, { toolCallId: "tc_1" })
    return {
      output: JSON.parse(result.output) as Record<string, unknown>,
      trace: JSON.parse(tool.config.trace.formatContent(input, result)) as { headline: string },
    }
  }

  test("a command's token reads as the invoking user while it runs, and is revoked when it ends", async () => {
    const at = target()
    const runner = new FakeRunner()
    const during: Array<{ token: string; session: Awaited<ReturnType<typeof sessionTokens.validate>> }> = []
    runner.duringExec = async (options) => {
      const api = await options.api?.()
      if (api) during.push({ token: api.token, session: await sessionTokens.validate(api.token) })
    }

    await runCommand(commandTool(runner, at, null, "usr_invoker"))

    expect({
      during: during.map(
        ({ session }) =>
          session && {
            invokingUserId: session.invokingUserId,
            personaId: session.personaId,
            streamId: session.streamId,
            capturedStreamIds: session.capturedStreamIds,
          }
      ),
      after: await sessionTokens.validate(during[0]!.token),
    }).toEqual({
      during: [
        {
          invokingUserId: "usr_invoker",
          personaId: "persona_ariadne",
          streamId: at.streamId,
          capturedStreamIds: [at.streamId],
        },
      ],
      after: null,
    })
  })
})
