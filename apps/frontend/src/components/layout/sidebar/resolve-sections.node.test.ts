import { describe, it, expect } from "vitest"
import {
  StreamTypes,
  Visibilities,
  ALL_SIDEBAR_CONFIG,
  SMART_SIDEBAR_CONFIG,
  SIDEBAR_CONFIG_VERSION,
} from "@threahq/types"
import { resolveSections, findSourceLabelId, type ResolveSectionsInput } from "./resolve-sections"
import { customSectionId, labelSectionId } from "./sidebar-config"
import type { SectionKey, StreamItemData, UrgencyLevel } from "./types"

interface ItemOverrides {
  id: string
  section?: SectionKey
  urgency?: UrgencyLevel
  type?: StreamItemData["type"]
  displayName?: string | null
  slug?: string | null
  /** Minutes since epoch for the last message — controls activity ordering. */
  activity?: number
  rootStreamId?: string
}

function makeItem(overrides: ItemOverrides): StreamItemData {
  const { id, section = "other", urgency = "quiet", type = StreamTypes.SCRATCHPAD, activity = 0 } = overrides
  const createdAt = new Date(activity * 60_000).toISOString()
  return {
    id,
    workspaceId: "ws_1",
    type,
    displayName: overrides.displayName ?? id,
    slug: overrides.slug ?? null,
    description: null,
    visibility: Visibilities.PRIVATE,
    parentStreamId: null,
    rootStreamId: overrides.rootStreamId ?? null,
    companionMode: "off",
    companionPersonaId: null,
    createdBy: "user_1",
    createdAt,
    updatedAt: createdAt,
    archivedAt: null,
    lastMessagePreview: { authorId: "user_2", authorType: "user", content: "x", createdAt },
    urgency,
    section,
  }
}

/** Fill resolver-input defaults so each test only states what it cares about. */
function makeInput(
  over: Partial<ResolveSectionsInput> & Pick<ResolveSectionsInput, "processedStreams">
): ResolveSectionsInput {
  return {
    virtualDmStreams: [],
    getUnreadCount: () => 0,
    streamIdsByLabel: new Map(),
    unreadStreamIds: new Set(),
    inboxArrivedAt: {},
    joinedAtByStreamId: new Map(),
    streamTypeById: new Map(),
    ...over,
  }
}

/**
 * Collapse the resolver output to a comparable shape: section id → item ids.
 * The quick-links block is a positional placeholder that draws no streams, so it
 * is dropped here — these tests are about how streams partition into sections.
 */
function shape(over: Parameters<typeof makeInput>[0], preset = SMART_SIDEBAR_CONFIG) {
  return resolveSections(preset, makeInput(over))
    .filter((resolved) => resolved.section.spec.kind !== "quicklinks")
    .map((resolved) => ({
      id: resolved.section.id,
      items: resolved.items.map((item) => item.id),
    }))
}

function unreadFrom(unreadIds: Set<string>) {
  return (streamId: string) => (unreadIds.has(streamId) ? 1 : 0)
}

describe("resolveSections — Smart preset", () => {
  it("partitions streams into important / recent / other buckets", () => {
    const processedStreams = [
      makeItem({ id: "imp_1", section: "important", urgency: "mentions" }),
      makeItem({ id: "rec_1", section: "recent", activity: 10 }),
      makeItem({ id: "oth_1", section: "other", activity: 1 }),
    ]
    const virtualDmStreams = [makeItem({ id: "vdm_1", section: "other", type: StreamTypes.DM, activity: 2 })]

    expect(shape({ processedStreams, virtualDmStreams, getUnreadCount: () => 0 })).toEqual([
      { id: "important", items: ["imp_1"] },
      { id: "recent", items: ["rec_1"] },
      // virtual DMs carry section "other", so they join the Everything Else bucket,
      // ordered statically (no joinedAt map here, so createdAt fallback: vdm_1 @2 before oth_1 @1).
      { id: "other", items: ["vdm_1", "oth_1"] },
    ])
  })

  it("Recent fills unreads then reads up to 5 total", () => {
    const processedStreams = [
      makeItem({ id: "u1", section: "recent", activity: 100 }),
      makeItem({ id: "u2", section: "recent", activity: 90 }),
      makeItem({ id: "r1", section: "recent", activity: 80 }),
      makeItem({ id: "r2", section: "recent", activity: 70 }),
      makeItem({ id: "r3", section: "recent", activity: 60 }),
      makeItem({ id: "r4", section: "recent", activity: 50 }),
    ]
    const getUnreadCount = unreadFrom(new Set(["u1", "u2"]))
    const recent = resolveSections(SMART_SIDEBAR_CONFIG, makeInput({ processedStreams, getUnreadCount })).find(
      (r) => r.section.id === "recent"
    )
    // 2 unreads + 3 reads = 5, dropping r4.
    expect(recent?.items.map((i) => i.id)).toEqual(["u1", "u2", "r1", "r2", "r3"])
  })

  it("moves reads capped out of Recent into Everything Else", () => {
    const processedStreams = Array.from({ length: 6 }, (_, i) =>
      makeItem({ id: `r${i + 1}`, section: "recent", activity: 100 - i })
    )

    expect(shape({ processedStreams })).toEqual([
      { id: "important", items: [] },
      { id: "recent", items: ["r1", "r2", "r3", "r4", "r5"] },
      { id: "other", items: ["r6"] },
    ])
  })
})

describe("resolveSections — static order", () => {
  it("does not reorder within a section when a stream receives new activity", () => {
    const base = [
      makeItem({ id: "s_old", section: "other", activity: 1 }),
      makeItem({ id: "s_new", section: "other", activity: 2 }),
    ]
    const joinedAtByStreamId = new Map([
      ["s_old", "2026-01-01T00:00:00.000Z"],
      ["s_new", "2026-01-02T00:00:00.000Z"],
    ])
    const before = shape({ processedStreams: base, joinedAtByStreamId })

    // s_old gets a brand-new message — the highest activity of the two — but its
    // joinedAt (and everyone else's) is unchanged.
    const afterActivity = base.map((item) =>
      item.id === "s_old"
        ? { ...item, lastMessagePreview: { ...item.lastMessagePreview!, createdAt: "2026-09-01T00:00:00.000Z" } }
        : item
    )
    const after = shape({ processedStreams: afterActivity, joinedAtByStreamId })

    expect(after).toEqual(before)
    expect(before.find((r) => r.id === "other")?.items).toEqual(["s_new", "s_old"])
  })
})

describe("resolveSections — All preset", () => {
  it("should sort scratchpads by activity and channels, DMs and docs by name, with system then virtual DMs last", () => {
    const processedStreams = [
      makeItem({ id: "sp_a", type: StreamTypes.SCRATCHPAD, displayName: "Alpha", activity: 5 }),
      makeItem({ id: "sp_z", type: StreamTypes.SCRATCHPAD, displayName: "Zulu", activity: 10 }),
      makeItem({ id: "ch_b", type: StreamTypes.CHANNEL, slug: "beta", activity: 9 }),
      makeItem({ id: "ch_a", type: StreamTypes.CHANNEL, slug: "alpha", activity: 1 }),
      makeItem({ id: "dm_z", type: StreamTypes.DM, displayName: "Zed", activity: 9 }),
      makeItem({ id: "dm_a", type: StreamTypes.DM, displayName: "Ann", activity: 1 }),
      makeItem({ id: "sys_1", type: StreamTypes.SYSTEM, displayName: "System" }),
      makeItem({ id: "doc_r", type: StreamTypes.DOC, displayName: "Roadmap", activity: 9 }),
      makeItem({ id: "doc_b", type: StreamTypes.DOC, displayName: "Brief", activity: 1 }),
    ]
    const virtualDmStreams = [makeItem({ id: "vdm_1", type: StreamTypes.DM, displayName: "Aaron", activity: 0 })]

    expect(shape({ processedStreams, virtualDmStreams, getUnreadCount: () => 0 }, ALL_SIDEBAR_CONFIG)).toEqual([
      { id: "scratchpads", items: ["sp_z", "sp_a"] },
      { id: "channels", items: ["ch_a", "ch_b"] },
      { id: "docs", items: ["doc_b", "doc_r"] },
      { id: "dms", items: ["dm_a", "dm_z", "sys_1", "vdm_1"] },
    ])
  })

  it("should apply a stored order and reverse within each DM group, keeping virtual DM drafts last and A–Z", () => {
    const config = {
      ...ALL_SIDEBAR_CONFIG,
      sections: [
        {
          id: "scratchpads",
          spec: { kind: "type" as const, streamType: "scratchpad" as const },
          order: "name" as const,
        },
        { id: "dms", spec: { kind: "type" as const, streamType: "dm" as const }, reverse: true },
      ],
    }
    const processedStreams = [
      makeItem({ id: "sp_a", type: StreamTypes.SCRATCHPAD, displayName: "Alpha", activity: 5 }),
      makeItem({ id: "sp_z", type: StreamTypes.SCRATCHPAD, displayName: "Zulu", activity: 10 }),
      makeItem({ id: "dm_a", type: StreamTypes.DM, displayName: "Ann" }),
      makeItem({ id: "dm_z", type: StreamTypes.DM, displayName: "Zed" }),
    ]
    const virtualDmStreams = [
      makeItem({ id: "vdm_a", type: StreamTypes.DM, displayName: "Aaron" }),
      makeItem({ id: "vdm_z", type: StreamTypes.DM, displayName: "Zoe" }),
    ]

    expect(shape({ processedStreams, virtualDmStreams }, config)).toEqual([
      { id: "scratchpads", items: ["sp_a", "sp_z"] },
      { id: "dms", items: ["dm_z", "dm_a", "vdm_a", "vdm_z"] },
    ])
  })
})

describe("resolveSections — section order", () => {
  it("should apply a stored order and reverse to a smart bucket", () => {
    const config = {
      ...SMART_SIDEBAR_CONFIG,
      sections: [
        { id: "recent", spec: { kind: "smart" as const, bucket: "recent" as const }, reverse: true },
        {
          id: "other",
          spec: { kind: "smart" as const, bucket: "other" as const },
          order: "joined" as const,
          reverse: true,
        },
      ],
    }
    const processedStreams = [
      makeItem({ id: "r_old", section: "recent", activity: 10 }),
      makeItem({ id: "r_new", section: "recent", activity: 30 }),
      makeItem({ id: "o_early", section: "other" }),
      makeItem({ id: "o_late", section: "other" }),
    ]
    const joinedAtByStreamId = new Map([
      ["o_early", "2026-01-01T00:00:00.000Z"],
      ["o_late", "2026-02-01T00:00:00.000Z"],
    ])

    expect(shape({ processedStreams, joinedAtByStreamId }, config)).toEqual([
      { id: "recent", items: ["r_old", "r_new"] },
      { id: "other", items: ["o_early", "o_late"] },
    ])
  })
})

describe("resolveSections — label sections", () => {
  const labelFirst = {
    version: SIDEBAR_CONFIG_VERSION,
    basePreset: "smart" as const,
    sections: [
      { id: labelSectionId("lbl_1"), spec: { kind: "label" as const, labelId: "lbl_1" } },
      { id: "recent", spec: { kind: "smart" as const, bucket: "recent" as const } },
    ],
    // Quick links are irrelevant to section resolution; an empty list satisfies the type.
    quickLinks: [],
  }

  it("claims labeled streams for the topmost label section, removing them from buckets below", () => {
    const processedStreams = [
      makeItem({ id: "s_old", section: "recent", activity: 1 }),
      makeItem({ id: "s_new", section: "recent", activity: 9 }),
      makeItem({ id: "s_other", section: "other", activity: 5 }),
    ]
    // s_new and s_other carry the label; s_old does not.
    const streamIdsByLabel = new Map([["lbl_1", new Set(["s_new", "s_other"])]])

    const result = resolveSections(labelFirst, makeInput({ processedStreams, streamIdsByLabel })).map((r) => ({
      id: r.section.id,
      items: r.items.map((i) => i.id),
    }))

    expect(result).toEqual([
      // Label lens (topmost): both labeled streams, static order (createdAt fallback).
      { id: labelSectionId("lbl_1"), items: ["s_new", "s_other"] },
      // Recent no longer shows s_new — it was claimed by the label section above.
      { id: "recent", items: ["s_old"] },
    ])
  })

  it("a pinned label lens trumps a bucket above it: labeled streams leave the bucket", () => {
    const recentFirst = {
      version: SIDEBAR_CONFIG_VERSION,
      basePreset: "smart" as const,
      sections: [
        { id: "recent", spec: { kind: "smart" as const, bucket: "recent" as const } },
        { id: labelSectionId("lbl_1"), spec: { kind: "label" as const, labelId: "lbl_1" } },
      ],
      quickLinks: [],
    }
    const processedStreams = [
      makeItem({ id: "s_old", section: "recent", activity: 1 }),
      makeItem({ id: "s_new", section: "recent", activity: 9 }),
      makeItem({ id: "s_other", section: "other", activity: 5 }),
    ]
    const streamIdsByLabel = new Map([["lbl_1", new Set(["s_new", "s_other"])]])

    const result = resolveSections(recentFirst, makeInput({ processedStreams, streamIdsByLabel })).map((r) => ({
      id: r.section.id,
      items: r.items.map((i) => i.id),
    }))

    expect(result).toEqual([
      // Recent loses s_new to the label lens even though it is ordered above —
      // a pinned label claims its streams out of the automatic buckets.
      { id: "recent", items: ["s_old"] },
      // Label lens shows both labeled streams, static order (createdAt fallback).
      { id: labelSectionId("lbl_1"), items: ["s_new", "s_other"] },
    ])
  })
})

describe("resolveSections — custom sections", () => {
  function customSpec(sectionId: string, streamIds: string[]) {
    return { kind: "custom" as const, sectionId, name: sectionId, streamIds }
  }

  it("trumps order: a stream filed in a custom section shows only there, even when a section above would claim it", () => {
    // Recent is ordered first and would normally claim s_new, but s_new is filed
    // into the custom section below — so it appears only in the custom section.
    const config = {
      version: SIDEBAR_CONFIG_VERSION,
      basePreset: "smart" as const,
      sections: [
        { id: "recent", spec: { kind: "smart" as const, bucket: "recent" as const } },
        { id: customSectionId("sec_1"), spec: customSpec("sec_1", ["s_new"]) },
      ],
      quickLinks: [],
    }
    const processedStreams = [
      makeItem({ id: "s_old", section: "recent", activity: 1 }),
      makeItem({ id: "s_new", section: "recent", activity: 9 }),
    ]

    const result = resolveSections(config, makeInput({ processedStreams })).map((r) => ({
      id: r.section.id,
      items: r.items.map((i) => i.id),
    }))

    expect(result).toEqual([
      { id: "recent", items: ["s_old"] },
      { id: customSectionId("sec_1"), items: ["s_new"] },
    ])
  })

  it("keeps a stream in only the first custom section when two list it (single membership)", () => {
    const config = {
      version: SIDEBAR_CONFIG_VERSION,
      basePreset: "smart" as const,
      sections: [
        { id: customSectionId("sec_a"), spec: customSpec("sec_a", ["s_x"]) },
        { id: customSectionId("sec_b"), spec: customSpec("sec_b", ["s_x"]) },
      ],
      quickLinks: [],
    }
    const processedStreams = [makeItem({ id: "s_x", section: "other", activity: 1 })]

    const result = resolveSections(config, makeInput({ processedStreams })).map((r) => ({
      id: r.section.id,
      items: r.items.map((i) => i.id),
    }))

    expect(result).toEqual([
      { id: customSectionId("sec_a"), items: ["s_x"] },
      { id: customSectionId("sec_b"), items: [] },
    ])
  })
})

describe("resolveSections — Unread section", () => {
  const SECTIONS_VERSION = SIDEBAR_CONFIG_VERSION
  // Unread at the top, then the two smart buckets it draws from. Membership is
  // the unread set (`unreadStreamIds`), supplied by the caller — the resolver
  // renders it verbatim and never re-derives it from live counts (muting etc. is
  // decided upstream).
  const unreadFirst = {
    version: SECTIONS_VERSION,
    basePreset: "smart" as const,
    sections: [
      { id: "unread", spec: { kind: "unread" as const } },
      { id: "recent", spec: { kind: "smart" as const, bucket: "recent" as const } },
      { id: "other", spec: { kind: "smart" as const, bucket: "other" as const } },
    ],
    quickLinks: [],
  }

  it("pulls unread members out of the smart buckets into Unread", () => {
    const processedStreams = [
      makeItem({ id: "u1", section: "recent", urgency: "activity", activity: 9 }),
      makeItem({ id: "r1", section: "recent", activity: 5 }),
    ]

    expect(shape({ processedStreams, unreadStreamIds: new Set(["u1"]) }, unreadFirst)).toEqual([
      { id: "unread", items: ["u1"] },
      // u1 moved to Unread; r1 (not unread) stays in Recent.
      { id: "recent", items: ["r1"] },
      { id: "other", items: [] },
    ])
  })

  it("drops the ghost: a custom-filed unread member shows only in Unread, not its custom home", () => {
    const config = {
      version: SECTIONS_VERSION,
      basePreset: "smart" as const,
      sections: [
        { id: "unread", spec: { kind: "unread" as const } },
        { id: "recent", spec: { kind: "smart" as const, bucket: "recent" as const } },
        {
          id: customSectionId("sec_1"),
          spec: { kind: "custom" as const, sectionId: "sec_1", name: "Pinned", streamIds: ["c1"] },
        },
      ],
      quickLinks: [],
    }
    const processedStreams = [
      makeItem({ id: "u1", section: "recent", urgency: "activity", activity: 9 }),
      makeItem({ id: "c1", section: "recent", urgency: "activity", activity: 5 }),
    ]

    expect(shape({ processedStreams, unreadStreamIds: new Set(["u1", "c1"]) }, config)).toEqual([
      // Both unread members surface here, by activity — one copy each, no ghost.
      { id: "unread", items: ["u1", "c1"] },
      { id: "recent", items: [] },
      // c1's custom home is empty while it's unread (it returns once read).
      { id: customSectionId("sec_1"), items: [] },
    ])
  })

  it("should sort Unread oldest arrival first by default", () => {
    const processedStreams = [
      makeItem({ id: "u1", section: "recent", urgency: "activity", activity: 1 }),
      makeItem({ id: "u2", section: "recent", urgency: "activity", activity: 2 }),
      makeItem({ id: "u3", section: "recent", urgency: "activity", activity: 3 }),
    ]

    const result = shape(
      {
        processedStreams,
        unreadStreamIds: new Set(["u1", "u2", "u3"]),
        inboxArrivedAt: {
          u1: "2026-01-03T00:00:00.000Z",
          u2: "2026-01-01T00:00:00.000Z",
          u3: "2026-01-02T00:00:00.000Z",
        },
      },
      unreadFirst
    )

    expect(result.find((r) => r.id === "unread")?.items).toEqual(["u2", "u3", "u1"])
  })

  it("should reverse the arrival order to newest arrival first", () => {
    const config = {
      ...unreadFirst,
      sections: [{ id: "unread", spec: { kind: "unread" as const }, reverse: true }],
    }
    const processedStreams = [
      makeItem({ id: "u1", section: "recent", urgency: "activity" }),
      makeItem({ id: "u2", section: "recent", urgency: "activity" }),
    ]

    const result = shape(
      {
        processedStreams,
        unreadStreamIds: new Set(["u1", "u2"]),
        inboxArrivedAt: { u1: "2026-01-01T00:00:00.000Z", u2: "2026-01-02T00:00:00.000Z" },
      },
      config
    )

    expect(result.find((r) => r.id === "unread")?.items).toEqual(["u2", "u1"])
  })
})

describe("findSourceLabelId", () => {
  const config = {
    version: SIDEBAR_CONFIG_VERSION,
    basePreset: "smart" as const,
    sections: [
      { id: labelSectionId("lbl_1"), spec: { kind: "label" as const, labelId: "lbl_1" } },
      { id: "recent", spec: { kind: "smart" as const, bucket: "recent" as const } },
    ],
    quickLinks: [],
  }

  it("returns the label id of the label section a stream is shown under", () => {
    const processedStreams = [
      makeItem({ id: "s_lab", section: "recent", activity: 5 }),
      makeItem({ id: "s_plain", section: "recent", activity: 3 }),
    ]
    const streamIdsByLabel = new Map([["lbl_1", new Set(["s_lab"])]])
    const resolved = resolveSections(config, makeInput({ processedStreams, streamIdsByLabel }))

    expect(findSourceLabelId("s_lab", resolved)).toBe("lbl_1")
  })
})

describe("resolveSections thread tree", () => {
  const thread = (id: string, rootStreamId: string, section: SectionKey = "recent", activity = 5) =>
    makeItem({ id, type: StreamTypes.THREAD, rootStreamId, section, activity, urgency: "activity" })

  function tree(over: Parameters<typeof makeInput>[0], preset = SMART_SIDEBAR_CONFIG) {
    return resolveSections(preset, makeInput(over))
      .filter((resolved) => resolved.section.spec.kind !== "quicklinks")
      .map((resolved) => ({
        id: resolved.section.id,
        items: resolved.items.map(
          (item) => `${item.treeParentId ? `${item.treeParentId}>` : ""}${item.id}${item.held ? " (held)" : ""}`
        ),
      }))
  }

  it("should nest a thread under its root's row when the root sits in another section", () => {
    const processedStreams = [
      makeItem({ id: "c_1", type: StreamTypes.CHANNEL, section: "other", slug: "general" }),
      thread("t_1", "c_1", "recent"),
    ]

    expect(tree({ processedStreams, getUnreadCount: unreadFrom(new Set(["t_1"])) })).toEqual([
      { id: "important", items: [] },
      { id: "recent", items: [] },
      { id: "other", items: ["c_1", "c_1>t_1"] },
    ])
  })

  it("should drop read threads from automatic sections but keep their root", () => {
    const processedStreams = [
      makeItem({ id: "c_1", type: StreamTypes.CHANNEL, section: "other", slug: "general" }),
      thread("t_read", "c_1", "recent"),
      thread("t_old", "c_1", "other"),
    ]

    expect(tree({ processedStreams })).toEqual([
      { id: "important", items: [] },
      { id: "recent", items: [] },
      { id: "other", items: ["c_1"] },
    ])
  })

  it("should keep a muted thread out even while it has unreads", () => {
    const processedStreams = [
      makeItem({ id: "c_1", type: StreamTypes.CHANNEL, section: "other", slug: "general" }),
      makeItem({ id: "t_muted", type: StreamTypes.THREAD, rootStreamId: "c_1", section: "recent", urgency: "quiet" }),
    ]

    expect(tree({ processedStreams, getUnreadCount: unreadFrom(new Set(["t_muted"])) })).toEqual([
      { id: "important", items: [] },
      { id: "recent", items: [] },
      { id: "other", items: ["c_1"] },
    ])
  })

  it("should keep a held thread after it's read, flagged held unless unread or kept", () => {
    const processedStreams = [
      makeItem({ id: "c_1", type: StreamTypes.CHANNEL, section: "other", slug: "general" }),
      thread("t_held", "c_1", "recent"),
      thread("t_held_unread", "c_1", "recent"),
      thread("t_held_agent", "c_1", "recent"),
      thread("t_read", "c_1", "recent"),
    ]

    expect(
      tree({
        processedStreams,
        getUnreadCount: unreadFrom(new Set(["t_held_unread"])),
        heldThreadIds: new Set(["t_held", "t_held_unread", "t_held_agent"]),
        keptThreadIds: new Set(["t_held_agent"]),
      })
    ).toEqual([
      { id: "important", items: [] },
      { id: "recent", items: [] },
      { id: "other", items: ["c_1", "c_1>t_held (held)", "c_1>t_held_agent", "c_1>t_held_unread"] },
    ])
  })

  it("should keep a custom-filed thread in its section and nest it only under a root filed alongside", () => {
    const config = {
      version: SIDEBAR_CONFIG_VERSION,
      basePreset: "smart" as const,
      sections: [
        {
          id: customSectionId("sec_1"),
          spec: { kind: "custom" as const, sectionId: "sec_1", name: "Filed", streamIds: ["t_1", "c_2", "t_2"] },
        },
        { id: "other", spec: { kind: "smart" as const, bucket: "other" as const } },
      ],
      quickLinks: [],
    }
    const processedStreams = [
      makeItem({ id: "c_1", type: StreamTypes.CHANNEL, section: "other", slug: "a" }),
      makeItem({ id: "c_2", type: StreamTypes.CHANNEL, section: "other", slug: "b" }),
      thread("t_1", "c_1"),
      thread("t_2", "c_2"),
    ]

    expect(tree({ processedStreams }, config)).toEqual([
      { id: customSectionId("sec_1"), items: ["t_1", "c_2", "c_2>t_2"] },
      { id: "other", items: ["c_1"] },
    ])
  })
})
