import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { installFakeCaches, uninstallFakeCaches } from "@/test/fake-caches"
import { SHARE_TARGET_CACHE } from "./sw-messages"
import { clearShareStash, readShareStash, readShareStashFiles, stashShareTarget } from "./share-target-storage"

const OWNER_A = "user_01AAA"
const OWNER_B = "user_01BBB"

beforeEach(installFakeCaches)
afterEach(uninstallFakeCaches)

function share(owner: string | null, files: File[] = []) {
  return stashShareTarget({ title: "T", text: "body", url: "https://example.com", files, owner })
}

describe("share stash ownership", () => {
  it("reads back a stash for the account it was bound to", async () => {
    await share(OWNER_A, [new File(["png-bytes"], "shot.png", { type: "image/png" })])

    const read = await readShareStash(OWNER_A)
    expect(read).toEqual({
      kind: "shared",
      meta: { title: "T", text: "body", url: "https://example.com", hasFiles: true },
    })
    expect((await readShareStashFiles(OWNER_A)).map((f) => f.name)).toEqual(["shot.png"])
  })

  it("hides another account's stash and its files", async () => {
    await share(OWNER_A, [new File(["png-bytes"], "shot.png", { type: "image/png" })])

    expect(await readShareStash(OWNER_B)).toEqual({ kind: "none" })
    expect(await readShareStashFiles(OWNER_B)).toEqual([])
  })

  it("keeps no content when the worker could not name an owner, and says so", async () => {
    await share(null, [new File(["png-bytes"], "shot.png", { type: "image/png" })])

    expect(await readShareStash(OWNER_A)).toEqual({ kind: "unclaimed" })
    expect(await readShareStashFiles(OWNER_A)).toEqual([])
    // The content itself was never written, so there is nothing for a later
    // account to find under the file keys either.
    const cache = await caches.open(SHARE_TARGET_CACHE)
    expect(await cache.match("/_share/file/0")).toBeUndefined()
  })

  it("should keep concurrent shares and consumption scoped to their owners", async () => {
    await Promise.all([share(OWNER_A, [new File(["a"], "a.png")]), share(OWNER_B, [new File(["b"], "b.png")])])
    await clearShareStash(OWNER_B)
    expect((await readShareStashFiles(OWNER_A)).map((file) => file.name)).toEqual(["a.png"])
    expect(await readShareStash(OWNER_B)).toEqual({ kind: "none" })
  })
})
