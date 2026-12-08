import { describe, expect, it } from "bun:test"
import { runHarnessKick } from "./harness-kick"

describe("runHarnessKick", () => {
  it("runs harnessd kick against the runtime session id", () => {
    const calls: unknown[][] = []
    const result = runHarnessKick(" ccs_1 ", {
      entrypoint: "/repo/extensions/harness-daemon/src/index.ts",
      bunExecutable: "/opt/bun/bin/bun",
      exists: () => true,
      spawnSync: (executable, args, options) => {
        calls.push([executable, args, options])
        return { status: 0, stdout: "kicked", stderr: "" }
      },
    })

    expect(result).toEqual({ ok: true })
    expect(calls).toEqual([
      ["/opt/bun/bin/bun", ["/repo/extensions/harness-daemon/src/index.ts", "kick", "ccs_1"], { encoding: "utf8" }],
    ])
  })

  it("fails loudly when the runtime is not in harnessd inventory", () => {
    const result = runHarnessKick("ccs_missing", {
      entrypoint: "/repo/index.ts",
      exists: () => true,
      spawnSync: () => ({
        status: 1,
        stdout: "",
        stderr: "harnessd: no agent found for ccs_missing\n",
      }),
    })

    expect(result).toEqual({ ok: false, error: "harnessd: no agent found for ccs_missing" })
  })
})
