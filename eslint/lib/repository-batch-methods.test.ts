import { describe, expect, test } from "bun:test"
import { repositoryBatchMethods } from "./repository-batch-methods.js"
import { BATCH_METHODS_FILE, batchSibling, scanRepositoryBatchMethods } from "./repository-batch-methods-scan"

describe("the repository batch-method map behind threa/no-row-call-in-loop-with-batch-sibling", () => {
  test("pairs a row method with its set-based sibling", () => {
    const methods = new Set(["findById", "findByIds", "insert", "insertMany", "get", "gets", "update"])
    expect({
      findById: batchSibling("findById", methods),
      insert: batchSibling("insert", methods),
      get: batchSibling("get", methods),
      update: batchSibling("update", methods),
    }).toEqual({ findById: "findByIds", insert: "insertMany", get: "gets", update: null })
  })

  test("matches the repositories in the tree", () => {
    expect(
      repositoryBatchMethods,
      `${BATCH_METHODS_FILE} is stale. Regenerate it: bun eslint/lib/repository-batch-methods-scan.ts`
    ).toEqual(scanRepositoryBatchMethods())
  }, 60_000)
})
