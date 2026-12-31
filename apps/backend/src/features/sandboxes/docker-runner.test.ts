import { afterAll, afterEach, beforeAll, describe, expect, spyOn, test } from "bun:test"
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { basename, dirname, join } from "node:path"
import * as boxFiles from "./box-files"
import { DockerSandboxRunner } from "./docker-runner"

const TOKEN = "threa_sk_docker_runner_secret"
const FIELD = "\x1f"

const FAKE_DOCKER = `#!/bin/sh
line="\${THREA_SANDBOX_TOKEN-}"
for a in "$@"; do line="$line${FIELD}$a"; done
printf '%s\\n' "$line" >> "$FAKE_DOCKER_LOG"
case "$1" in
  run) echo box_1 ;;
  exec)
    case "$*" in
      *broker.js*) echo ready ;;
      *print-chunks*) printf 1234; sleep 0.2; printf 5678; sleep 0.2; printf 9 ;;
      *timeout*) sleep 0.2; echo out ;;
    esac ;;
esac
exit 0
`

interface DockerCall {
  envToken: string
  args: string[]
}

describe("DockerSandboxRunner", () => {
  let root: string
  let log: string
  let savedEnv: { PATH?: string; FAKE_DOCKER_LOG?: string }
  const hostDirs: string[] = []
  const hostUid = String(process.getuid!())

  beforeAll(() => {
    root = mkdtempSync(join(tmpdir(), "docker-runner-test-"))
    const bin = join(root, "bin")
    mkdirSync(bin)
    writeFileSync(join(bin, "docker"), FAKE_DOCKER)
    chmodSync(join(bin, "docker"), 0o755)
    log = join(root, "docker.log")
    savedEnv = { PATH: process.env.PATH, FAKE_DOCKER_LOG: process.env.FAKE_DOCKER_LOG }
    process.env.PATH = `${bin}:${process.env.PATH}`
    process.env.FAKE_DOCKER_LOG = log
    spyOn(boxFiles, "buildBoxFiles").mockResolvedValue({
      broker: new TextEncoder().encode("broker"),
      cli: new TextEncoder().encode("cli"),
      version: "v1",
    })
  })

  afterEach(() => writeFileSync(log, ""))

  afterAll(() => {
    for (const [key, value] of Object.entries(savedEnv)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
    rmSync(root, { recursive: true, force: true })
    for (const dir of hostDirs) rmSync(dir, { recursive: true, force: true })
  })

  function calls(): DockerCall[] {
    return readFileSync(log, "utf8")
      .split("\n")
      .filter((line) => line.length > 0)
      .map((line) => {
        const [envToken, ...args] = line.split(FIELD)
        return { envToken: envToken!, args }
      })
  }

  function mountedApiDir(): string | undefined {
    const dir = calls()
      .flatMap((call) => call.args)
      .map((arg) => /^(.+\/api):[^:]+:ro$/.exec(arg)?.[1])
      .find((match) => match !== undefined)
    if (dir) hostDirs.push(dirname(dir))
    return dir
  }

  function describeExec(call: DockerCall): string {
    const user = call.args[call.args.indexOf("--user") + 1]
    if (call.args.some((arg) => arg.endsWith("/broker.js"))) return `${user}:broker`
    if (call.args.includes("sh") && call.args.at(-1)?.startsWith("kill -KILL -1")) return `${user}:kill`
    const box = call.args.indexOf("box_1")
    return `${user}:${call.args.slice(box + 1).join(" ")}`
  }

  function execs(): string[] {
    return calls()
      .filter((call) => call.args[0] === "exec")
      .map(describeExec)
  }

  test("should start the broker as the backend's uid with the token only in its environment, run the command as sandbox under an in-box deadline, and kill both uids before and after when a command with API access runs", async () => {
    const apiPort = 40000 + Math.floor(Math.random() * 20000)
    const runner = new DockerSandboxRunner({ apiPort })
    const box = await runner.create({ internet: false, workspaceId: "ws_1", streamId: "stream_1" })
    const apiMount = mountedApiDir()
    writeFileSync(log, "")

    const result = await runner.exec(box, "echo hi", {
      timeoutSec: 30,
      maxOutputBytes: 1000,
      api: async () => ({ token: TOKEN, workspaceId: "ws_1" }),
    })

    const recorded = calls()
    const sequence = execs()
    expect({
      box,
      stdout: result.stdout,
      apiMount: apiMount && basename(dirname(apiMount)),
      apiDirMode: (statSync(apiMount!).mode & 0o777).toString(8),
      before: sequence.slice(0, 2),
      broker: sequence[2],
      command: sequence[3],
      after: sequence.slice(4).sort(),
      tokenInAnyArgv: recorded.some((call) => call.args.some((arg) => arg.includes(TOKEN))),
      tokenInEnvOf: recorded.filter((call) => call.envToken === TOKEN).map(describeExec),
    }).toEqual({
      box: "box_1",
      stdout: "out\n",
      apiMount: `threa-sandbox-${hostUid}-${apiPort}`,
      apiDirMode: "700",
      before: ["sandbox:kill", `${hostUid}:kill`],
      broker: `${hostUid}:broker`,
      command: "sandbox:timeout -s KILL 30 sh -c echo hi",
      after: [`${hostUid}:kill`, "sandbox:kill"].sort(),
      tokenInAnyArgv: false,
      tokenInEnvOf: [`${hostUid}:broker`],
    })
  })

  test("should keep only the first maxOutputBytes and say so when a command prints more over time", async () => {
    const runner = new DockerSandboxRunner({ apiPort: 40000 + Math.floor(Math.random() * 20000) })
    const box = await runner.create({ internet: false, workspaceId: "ws_1", streamId: "stream_1" })
    mountedApiDir()

    const result = await runner.exec(box, "print-chunks", { timeoutSec: 5, maxOutputBytes: 6 })

    expect(result).toMatchObject({ stdout: "123456", truncated: true })
  })

  test("should run one command at a time per box when two execs are sent at once", async () => {
    const runner = new DockerSandboxRunner({ apiPort: 40000 + Math.floor(Math.random() * 20000) })
    const box = await runner.create({ internet: true, workspaceId: "ws_1", streamId: "stream_1" })
    mountedApiDir()
    writeFileSync(log, "")

    await Promise.all([
      runner.exec(box, "echo first", { timeoutSec: 5, maxOutputBytes: 1000 }),
      runner.exec(box, "echo second", { timeoutSec: 5, maxOutputBytes: 1000 }),
    ])

    expect(execs()).toEqual([
      "sandbox:kill",
      `${hostUid}:kill`,
      "sandbox:timeout -s KILL 5 sh -c echo first",
      "sandbox:kill",
      "sandbox:kill",
      `${hostUid}:kill`,
      "sandbox:timeout -s KILL 5 sh -c echo second",
      "sandbox:kill",
    ])
  })
})
