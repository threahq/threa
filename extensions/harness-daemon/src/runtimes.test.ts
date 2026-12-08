import { expect, test } from "bun:test"
import { spawnRuntimeCatalog } from "./runtimes"

test("should list both runtimes as installed with their resolved paths when both binaries are on PATH", () => {
  const lookup = (bin: string): string | undefined => `/usr/local/bin/${bin}`
  expect(spawnRuntimeCatalog({ env: {}, lookup })).toEqual([
    {
      value: "claude",
      label: "Claude Code",
      thinkingLevels: ["low", "medium", "high", "xhigh", "max"],
      installed: true,
      models: expect.any(Array),
      description: "/usr/local/bin/claude",
    },
    {
      value: "pi",
      label: "Pi",
      thinkingLevels: ["off", "minimal", "low", "medium", "high", "xhigh", "max"],
      installed: true,
      models: expect.any(Array),
      description: "/usr/local/bin/pi",
    },
  ])
})

test("should prefer the env override path over PATH lookup when the override is set", () => {
  const lookup = (bin: string): string | undefined => `/usr/local/bin/${bin}`
  const env = { THREA_HARNESSD_CLAUDE_BIN: "/opt/custom/claude" }
  expect(spawnRuntimeCatalog({ env, lookup })).toEqual([
    {
      value: "claude",
      label: "Claude Code",
      thinkingLevels: ["low", "medium", "high", "xhigh", "max"],
      installed: true,
      models: expect.any(Array),
      description: "/opt/custom/claude",
    },
    {
      value: "pi",
      label: "Pi",
      thinkingLevels: ["off", "minimal", "low", "medium", "high", "xhigh", "max"],
      installed: true,
      models: expect.any(Array),
      description: "/usr/local/bin/pi",
    },
  ])
})

test("should keep a runtime whose binary is missing in the catalog as not installed", () => {
  const lookup = (bin: string): string | undefined => (bin === "pi" ? "/usr/local/bin/pi" : undefined)
  expect(spawnRuntimeCatalog({ env: {}, lookup })).toEqual([
    {
      value: "claude",
      label: "Claude Code",
      thinkingLevels: ["low", "medium", "high", "xhigh", "max"],
      installed: false,
      models: [],
    },
    {
      value: "pi",
      label: "Pi",
      thinkingLevels: ["off", "minimal", "low", "medium", "high", "xhigh", "max"],
      installed: true,
      models: expect.any(Array),
      description: "/usr/local/bin/pi",
    },
  ])
})
