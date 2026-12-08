import { describe, expect, test } from "bun:test"
import { mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createFileThreadStore } from "./connector"

describe("createFileThreadStore", () => {
  test("starts empty without a file and keeps what it saved", () => {
    const store = createFileThreadStore(join(mkdtempSync(join(tmpdir(), "t3threads-")), "threads.json"))
    expect(store.load()).toEqual({ threads: {} })

    const model = { instanceId: "codex", model: "gpt-5.5", options: [{ id: "reasoningEffort", value: "high" }] }
    const spawns = { msg_spawn: { title: "helper", model }, stream_thread: { title: "other" } }
    const delivered = { thread_a: "run_2" }
    const posted = { thread_a: ["run_4"] }
    store.save({ threads: { stream_root: "thread_a" }, model, spawns, delivered, posted })

    expect(store.load()).toEqual({ threads: { stream_root: "thread_a" }, model, spawns, delivered, posted })
  })

  test.each(['{"threads": {"stream_root": "thr', "[]", "null"])(
    "a damaged file throws rather than reading as no links: %p",
    (content) => {
      const path = join(mkdtempSync(join(tmpdir(), "t3threads-")), "threads.json")
      writeFileSync(path, content)

      expect(() => createFileThreadStore(path).load()).toThrow(`Could not read ${path}`)
    }
  )
})

test("should persist attachment identity and owed delivery together across file-store restart", () => {
  const path = join(mkdtempSync(join(tmpdir(), "t3threads-")), "threads.json")
  const state = {
    threads: { stream_root: "thread_a" },
    attachments: { thread_a: { run_1: "request_1" } },
    owed: { thread_a: ["run_1"] },
  }
  createFileThreadStore(path).save(state)
  expect(createFileThreadStore(path).load()).toEqual(state)
})
