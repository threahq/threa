import { afterAll, beforeEach, describe, expect, spyOn, test } from "bun:test"
import { Sandbox } from "railway"
import * as boxFiles from "./box-files"
import { RailwaySandboxRunner } from "./railway-runner"

interface ExecCall {
  script: string
  env: Record<string, string> | undefined
}

/** Records what the runner asks Railway to run, and answers every exec with success. */
function fakeSandbox() {
  const execs: ExecCall[] = []
  const writes: string[] = []
  const sandbox = {
    id: "sbx_1",
    status: "RUNNING",
    exec: async (script: string, options?: { env?: Record<string, string> }) => {
      execs.push({ script, env: options?.env })
      return { exitCode: 0, stdout: "", stderr: "", timedOut: false, truncated: false }
    },
    files: {
      write: async (path: string) => {
        writes.push(path)
      },
    },
    destroy: async () => {},
  }
  return { sandbox, execs, writes }
}

describe("RailwaySandboxRunner", () => {
  const runner = new RailwaySandboxRunner({
    token: "project-token",
    environmentId: "env_1",
    apiUrl: "https://app.test",
  })
  let fake: ReturnType<typeof fakeSandbox>
  const create = spyOn(Sandbox, "create")
  const connect = spyOn(Sandbox, "connect")
  const build = spyOn(boxFiles, "buildBoxFiles").mockResolvedValue({
    broker: new TextEncoder().encode("broker"),
    cli: new TextEncoder().encode("cli"),
    version: "v1",
  })

  beforeEach(() => {
    fake = fakeSandbox()
    create.mockReset().mockResolvedValue(fake.sandbox as never)
    connect.mockReset().mockResolvedValue(fake.sandbox as never)
  })

  afterAll(() => {
    create.mockRestore()
    connect.mockRestore()
    build.mockRestore()
  })

  test("should create an isolated box whose setup drops only the sandbox user's egress when internet is off", async () => {
    await runner.create({ internet: false, workspaceId: "ws_1", streamId: "stream_1" })

    const options = (create.mock.calls[0] as unknown[])[1] as { networkIsolation?: string }
    expect({
      networkIsolation: options.networkIsolation,
      egressRules: fake.execs[0]!.script.split("\n").filter((line) => line.startsWith("nft add rule")),
    }).toEqual({
      networkIsolation: "ISOLATED",
      egressRules: ['nft add rule inet threa_sandbox out meta skuid sandbox oif != "lo" drop'],
    })
  })

  test("should run the command under the exec lock, after killing leftovers, in its own PID namespace as sandbox with no_new_privs and a cleared environment", async () => {
    await runner.exec("sbx_1", "echo hi", {
      timeoutSec: 30,
      maxOutputBytes: 1000,
      api: async () => ({ token: "threa_sk_secret", workspaceId: "ws_1" }),
    })

    const lines = fake.execs[0]!.script.split("\n")
    const commandLine = lines.findIndex((line) => line.includes('sh -c "$THREA_COMMAND"'))
    expect({
      lock: lines.slice(0, 2).map((line) => line.split(" ")[0]),
      killedBeforeCommand: lines.slice(0, commandLine).includes("pkill -KILL -u sandbox"),
      tokenUnsetBeforeCommand: lines.slice(0, commandLine).includes("unset THREA_SANDBOX_TOKEN"),
      launcher: lines[commandLine]!.slice(0, lines[commandLine]!.indexOf(" PATH=")),
    }).toEqual({
      lock: ["exec", "flock"],
      killedBeforeCommand: true,
      tokenUnsetBeforeCommand: true,
      launcher: "{ unshare --pid --fork --kill-child -- runuser -u sandbox -- setpriv --no-new-privs env -i",
    })
  })

  test("should stage an upload in root's staging dir and copy it into place as sandbox when a file is written", async () => {
    await runner.writeFiles("sbx_1", [{ path: "/work/out.txt", data: new TextEncoder().encode("hi") }])

    const copy = fake.execs[0]!
    expect({
      stagedUnder: fake.writes[0]!.slice(0, fake.writes[0]!.lastIndexOf("/")),
      stagedPathIsCopySource: copy.env?.STAGED === fake.writes[0],
      target: copy.env?.TARGET,
      copiesAsSandbox: copy.script.includes("runuser -u sandbox -- timeout -s KILL"),
    }).toEqual({
      stagedUnder: "/run/threa-in",
      stagedPathIsCopySource: true,
      target: "/work/out.txt",
      copiesAsSandbox: true,
    })
  })
})
