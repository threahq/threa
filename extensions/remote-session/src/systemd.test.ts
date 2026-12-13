import { describe, expect, test } from "bun:test"
import { connectorEntry, renderUserUnit } from "./systemd"

const UNIT = {
  description: "Threa Demo connector",
  runtimePath: "/usr/bin/node",
  entryPath: "/opt/demo/index.js",
  workingDirectory: "/home/u/.threa/demo/work",
  logDir: "/home/u/.threa/demo/log",
  envFile: "/home/u/.config/threa/demo.env",
}

describe("renderUserUnit", () => {
  test("a pinned value systemd would split is refused like a path", () => {
    expect(() => renderUserUnit({ ...UNIT, pinnedEnvironment: { NAME: "two words" } })).toThrow(
      "whitespace and backslashes"
    )
  })

  test("should render ConditionPathExists in [Unit] when given, and nothing otherwise", () => {
    const plain = renderUserUnit(UNIT)
    const guarded = renderUserUnit({ ...UNIT, conditionPathExists: "/home/u/.threa/demo/%i/session.json" })

    expect(guarded).toBe(
      plain.replace(
        "After=network-online.target\n",
        "After=network-online.target\nConditionPathExists=/home/u/.threa/demo/%i/session.json\n"
      )
    )
    expect(plain).not.toContain("Condition")
  })
})

describe("connectorEntry", () => {
  test("npx's cache is refused, since npm clears it under the unit", () => {
    expect(() =>
      connectorEntry("file:///home/u/.npm/_npx/abc/node_modules/@threahq/demo/install.js", "@threahq/demo")
    ).toThrow("npm install -g @threahq/demo")
  })
})
