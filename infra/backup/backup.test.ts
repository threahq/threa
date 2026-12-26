import { expect, test } from "bun:test"
import ingest from "./ingest/_worker.js"
import { latestBackup } from "./status"

const id = "20260101T180000Z-0123456789abcdef"
const finished = "2026-01-01T18:10:00Z"
const now = Date.parse("2026-01-02T00:00:00Z")
const parts = ["roles.age.00000", "control_plane.age.00000", "railway.age.00000", "complete.age"].map((file) => ({
  key: "v1/" + id + "/" + file,
  size: 10,
  last_modified: finished,
}))

test("freshness uses the snapshot start and requires a committed set", () => {
  expect(() => latestBackup([...parts, { ...parts[0], key: parts[0].key.replace("00000", "00002") }], now)).toThrow(
    "Missing archive part"
  )
  expect(latestBackup(parts, now).healthy).toBe(true)
  expect(latestBackup(parts, now + 12 * 3600_000).healthy).toBe(false)
  for (const part of parts)
    expect(() =>
      latestBackup(
        parts.filter((item) => item !== part),
        now
      )
    ).toThrow()
  expect(() =>
    latestBackup(
      parts.map((part) => ({ ...part, key: part.key.replace("v1/", "test/") })),
      now
    )
  ).toThrow()
})

test("only an uncommitted run can fall back to an older healthy backup", () => {
  const newer = parts.map((part) => ({ ...part, key: part.key.replace("T180000Z", "T200000Z") }))
  const without = (name: string) => [...parts, ...newer.filter((part) => !part.key.endsWith(name))]
  expect(latestBackup(without("complete.age"), now).id).toBe("v1/" + id)
  for (const archive of ["roles", "control_plane", "railway"]) {
    expect(() => latestBackup(without(archive + ".age.00000"), now)).toThrow("Missing archive part")
  }
})

test("ingress only accepts authenticated, size-limited, create-only archive uploads", async () => {
  const token = "a".repeat(64)
  const sha = (text: string) => new Bun.CryptoHasher("sha256").update(text).digest("hex")
  const writes: string[] = []
  const env = {
    UPLOAD_HASH: sha(token),
    ARCHIVE: {
      put(key: string, body: ReadableStream, options: { onlyIf: Headers; sha256: string }) {
        expect(options.onlyIf.get("if-none-match")).toBe("*")
        expect(options.sha256).toBe(sha("demo"))
        if (writes.includes(key)) return null
        writes.push(key)
        return {}
      },
    },
  }
  const path = parts[0].key
  async function request(method = "PUT", key = path, auth = token, size = 4) {
    const req = new Request("https://example.test/" + key, {
      method,
      headers: { authorization: "Bearer " + auth, "content-length": String(size), "x-content-sha256": sha("demo") },
      body: method === "PUT" ? "demo" : undefined,
    })
    return (await ingest.fetch(req, env)).status
  }
  expect(await request("GET")).toBe(405)
  expect(await request("DELETE")).toBe(405)
  expect(await request("PUT", path, "")).toBe(401)
  expect(await request("PUT", path, "b".repeat(64))).toBe(403)
  expect(await request("PUT", "other")).toBe(400)
  expect(await request("PUT", path, token, 33554433)).toBe(400)
  expect(writes).toEqual([])
  expect(await request()).toBe(201)
  expect(await request()).toBe(412)
  expect(writes).toEqual([path])
})
