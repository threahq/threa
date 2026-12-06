import { describe, expect, it } from "vitest"
import { reuseVersionProbe } from "./version-probe"

function fakeDirectory() {
  const calls: string[] = []
  const directory = {
    getFileHandle: async (name: string) => {
      calls.push(`get ${name}`)
    },
    removeEntry: async (name: string) => {
      calls.push(`remove ${name}`)
    },
  }
  return { directory, calls }
}

describe("reuseVersionProbe", () => {
  it("points the pool's version probe at one kept file per pool and leaves other entries alone", async () => {
    const { directory, calls } = fakeDirectory()
    const original = { ...directory }

    await reuseVersionProbe(directory, "threa-mirror-1a2b3c4d", async () => {
      await directory.getFileHandle(".opfs-sahpool-sync-check-x7f2k")
      await directory.removeEntry(".opfs-sahpool-sync-check-x7f2k")
      await directory.getFileHandle("mirror.sqlite3")
      await directory.removeEntry("stale.sqlite3")
    })

    expect(calls).toEqual([
      "get .opfs-sahpool-sync-check-threa-mirror-1a2b3c4d",
      "get mirror.sqlite3",
      "remove stale.sqlite3",
    ])
    expect(directory).toEqual(original)
  })

  it("restores the directory when the install fails", async () => {
    const { directory } = fakeDirectory()
    const original = { ...directory }

    await expect(
      reuseVersionProbe(directory, "threa-mirror-1a2b3c4d", async () => {
        throw new Error("locked")
      })
    ).rejects.toThrow("locked")

    expect(directory).toEqual(original)
  })
})
