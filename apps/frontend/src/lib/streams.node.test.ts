import { describe, it, expect } from "vitest"
import {
  collectSealedStreamIds,
  findArchivedAncestor,
  resolveDmDisplayName,
  resolveStreamName,
  streamBareName,
  streamChipSlug,
  streamLabel,
} from "./streams"

describe("streamLabel", () => {
  it("prefixes a channel with its slug", () => {
    expect(streamLabel({ type: "channel", slug: "general", displayName: null })).toBe("#general")
  })

  it("uses the displayName for a named non-channel stream", () => {
    expect(streamLabel({ type: "thread", slug: null, displayName: "Launch plan" })).toBe("Launch plan")
  })

  it("falls through to a context-appropriate placeholder when the stream has no name", () => {
    expect(streamLabel({ type: "scratchpad", slug: null, displayName: null }, "sidebar")).toBe("New scratchpad")
  })
})

describe("streamBareName", () => {
  it("names a channel by its slug without the sigil, and anything else by its displayName", () => {
    expect([
      streamBareName({ type: "channel", slug: "general", displayName: null }),
      streamBareName({ type: "channel", slug: null, displayName: "Legacy" }),
      streamBareName({ type: "scratchpad", slug: null, displayName: "Launch plan" }),
    ]).toEqual(["general", null, "Launch plan"])
  })
})

describe("resolveStreamName", () => {
  const users = [{ id: "user_peer", name: "Pierre Boberg" }]
  const dmPeers = [{ streamId: "stream_dm", userId: "user_peer" }]

  it("resolves a DM peer name even when the DM stream object isn't cached", () => {
    expect(resolveStreamName("stream_dm", { streams: [], users, dmPeers })).toBe("Pierre Boberg")
  })

  it("returns null when the id matches no DM peer and no cached stream", () => {
    expect(resolveStreamName("stream_gone", { streams: [], users: [], dmPeers: [] })).toBeNull()
  })
})

describe("resolveDmDisplayName", () => {
  const workspaceUsers = [
    { id: "user_viewer", name: "Viewer" },
    { id: "user_pierre", name: "Pierre Boberg" },
  ]

  it("returns the peer user's name when the DM peer is known", () => {
    const dmPeers = [{ streamId: "stream_dm_1", userId: "user_pierre" }]
    expect(resolveDmDisplayName("stream_dm_1", workspaceUsers, dmPeers)).toBe("Pierre Boberg")
  })
})

describe("streamChipSlug", () => {
  it("folds a scratchpad's display name into slug shape", () => {
    expect(streamChipSlug({ type: "scratchpad", slug: null, displayName: "Pi remote control" })).toBe(
      "pi-remote-control"
    )
  })

  it("strips punctuation and collapses separators", () => {
    expect(streamChipSlug({ type: "scratchpad", slug: null, displayName: "Kris's plan — v2!" })).toBe("kris-s-plan-v2")
  })
})

describe("findArchivedAncestor", () => {
  const rows: Record<
    string,
    { id: string; archivedAt: string | null; parentStreamId: string | null; rootStreamId: string | null }
  > = {
    chan: { id: "chan", archivedAt: null, parentStreamId: null, rootStreamId: null },
    thread_a: { id: "thread_a", archivedAt: "2026-01-01T00:00:00Z", parentStreamId: "chan", rootStreamId: "chan" },
    thread_b: { id: "thread_b", archivedAt: null, parentStreamId: "thread_a", rootStreamId: "chan" },
    thread_c: { id: "thread_c", archivedAt: null, parentStreamId: "thread_b", rootStreamId: "chan" },
    thread_live: { id: "thread_live", archivedAt: null, parentStreamId: "chan", rootStreamId: "chan" },
    archived_root: {
      id: "archived_root",
      archivedAt: "2026-01-01T00:00:00Z",
      parentStreamId: null,
      rootStreamId: null,
    },
  }
  const lookup = (id: string) => rows[id]

  it("names the nearest archived ancestor at any depth", () => {
    expect(findArchivedAncestor(rows.thread_c, lookup)).toEqual({ resolved: true, sealedBy: rows.thread_a })
    expect(findArchivedAncestor(rows.thread_b, lookup)).toEqual({ resolved: true, sealedBy: rows.thread_a })
  })

  it("resolves to nothing when every ancestor is live", () => {
    expect(findArchivedAncestor(rows.thread_live, lookup)).toEqual({ resolved: true, sealedBy: null })
    expect(findArchivedAncestor(rows.chan, lookup)).toEqual({ resolved: true, sealedBy: null })
  })

  it("falls back to an archived root when a chain link is missing", () => {
    const orphan = { id: "orphan", archivedAt: null, parentStreamId: "missing", rootStreamId: "archived_root" }
    expect(findArchivedAncestor(orphan, lookup)).toEqual({ resolved: true, sealedBy: rows.archived_root })
  })

  it("stops at the depth bound on a cyclic chain", () => {
    const cyclic = { id: "x", archivedAt: null, parentStreamId: "x", rootStreamId: null }
    expect(findArchivedAncestor(cyclic, () => cyclic)).toEqual({ resolved: false, sealedBy: null })
  })
})

describe("collectSealedStreamIds", () => {
  it("collects archived streams and everything under them, not unresolvable chains", () => {
    const sealed = collectSealedStreamIds([
      { id: "chan", archivedAt: null, parentStreamId: null },
      { id: "thread_a", archivedAt: "2026-01-01T00:00:00Z", parentStreamId: "chan", rootStreamId: "chan" },
      { id: "thread_b", archivedAt: null, parentStreamId: "thread_a", rootStreamId: "chan" },
      { id: "aside", archivedAt: null, parentStreamId: "thread_b", rootStreamId: null },
      { id: "thread_live", archivedAt: null, parentStreamId: "chan", rootStreamId: "chan" },
      { id: "orphan", archivedAt: null, parentStreamId: "missing", rootStreamId: "chan" },
    ])
    expect([...sealed].sort()).toEqual(["aside", "thread_a", "thread_b"])
  })
})
