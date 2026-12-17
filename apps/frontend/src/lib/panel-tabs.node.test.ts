import { describe, it, expect } from "vitest"
import {
  NO_PANELS,
  activatePanelTab,
  canonicalPanelLayout,
  closePanelTab,
  dropPanelTab,
  fitPanelLayout,
  fitPanelRows,
  focusPanelTab,
  followCurrentPanel,
  formatPanelLayout,
  fullPanelLayout,
  linkedPanelOf,
  openPanelTab,
  openPanelTabBeside,
  openPanelTabWith,
  parsePanelLayout,
  replacePanelTab,
  splitPanelTab,
  routePaneAfter,
  tabsBeside,
  type PanelLayout,
} from "./panel-tabs"

const at = parsePanelLayout
const spell = (layout: PanelLayout) => formatPanelLayout(layout)

describe("parsePanelLayout", () => {
  it("should read a single panel id as one active tab when the URL predates tabs", () => {
    expect(at("stream_a")).toEqual({ columns: [[{ ids: ["stream_a"], active: "stream_a" }]] })
  })

  it("should read sections side by side and stacked when the value has splits", () => {
    expect(at("a*.b-c--d.e")).toEqual({
      columns: [
        [{ ids: ["a", "b"], active: "a" }],
        [
          { ids: ["c"], active: "c" },
          { ids: ["d", "e"], active: "e" },
        ],
      ],
    })
  })

  it("should keep draft ids whole when they carry colons", () => {
    expect(at("draft:stream_p:msg_1.stream_b")).toEqual({
      columns: [[{ ids: ["draft:stream_p:msg_1", "stream_b"], active: "stream_b" }]],
    })
  })

  it("should drop a retired Conversations list pane when an old link or journal entry still names one", () => {
    expect(at("stream_1*.convs:stream_1-conv:conv_1")).toEqual({
      columns: [[{ ids: ["stream_1"], active: "stream_1" }], [{ ids: ["conv:conv_1"], active: "conv:conv_1" }]],
    })
    expect(at("convs:stream_1")).toEqual(NO_PANELS)
  })

  it("should read no panels when the param is missing or empty", () => {
    expect([at(null), at(""), at("*"), at("-.--")]).toEqual([NO_PANELS, NO_PANELS, NO_PANELS, NO_PANELS])
  })
})

describe("formatPanelLayout", () => {
  it("should write one spelling per arrangement when it round-trips", () => {
    const values = ["stream_a", "a.b", "a*.b", "a.b*.c", "a-b", "a*.b-c--d", "a--b-c*.d"]
    expect(values.map((value) => spell(at(value)))).toEqual(values)
  })
})

describe("opening", () => {
  it("should add a tab to the first section when the main view opens it", () => {
    expect(spell(openPanelTab(at("a.b*.c-d"), "x"))).toBe("a.b.c.x-d")
  })

  it("should open a first section when nothing is open", () => {
    expect(spell(openPanelTab(NO_PANELS, "x"))).toBe("x")
  })

  it("should split a column off to the right when a tab opens beside one in the last column", () => {
    expect(spell(openPanelTabBeside(at("a.b"), "b", "x"))).toBe("a.b-x")
  })

  it("should add to the top section of the next column when one is there", () => {
    expect(spell(openPanelTabBeside(at("a-b--c"), "a", "x"))).toBe("a-b.x--c")
  })

  it("should add a tab to the section holding the given tab when it is open", () => {
    expect(spell(openPanelTabWith(at("a-b*.c--d"), "c", "x"))).toBe("a-b.c.x--d")
  })
})

describe("activating and closing", () => {
  const layout = at("a.b*.c")

  it("should hand the section to the tab that slides into place when the active tab closes", () => {
    expect(spell(closePanelTab(layout, "b"))).toBe("a.c")
  })

  it("should close the section and its emptied column when its last tab closes", () => {
    expect([spell(closePanelTab(at("a-b-c"), "b")), spell(closePanelTab(at("a-b--c"), "b"))]).toEqual(["a-c", "a-c"])
  })
})

describe("replacePanelTab", () => {
  const layout = at("a.b*.c-d")

  it("should swap a tab in place when it navigates somewhere new", () => {
    expect(spell(replacePanelTab(layout, "b", "x"))).toBe("a.x*.c-d")
  })

  it("should move the target into the navigating tab's place when it is open in another section", () => {
    expect(spell(replacePanelTab(layout, "b", "d"))).toBe("a.d*.c")
  })

  it("should close the navigating tab and show the target when the target is a tab beside it", () => {
    expect([spell(replacePanelTab(layout, "b", "c")), spell(replacePanelTab(at("a.b.c"), "b", "c"))]).toEqual([
      "a.c-d",
      "a.c",
    ])
  })
})

describe("focusPanelTab", () => {
  it("should mark the focused tab wherever it sits and read it back focused and active", () => {
    const values = ["a**", "a**.b", "a.b**-c", "a-b--c.d**"]
    expect([values.map((value) => spell(at(value))), at("a**.b")]).toEqual([
      values,
      { columns: [[{ ids: ["a", "b"], active: "a" }]], focused: ["a"] },
    ])
  })

  it("should bring a tab to the front of its section when it is focused", () => {
    expect([spell(focusPanelTab(at("a.b-c"), "a")), spell(focusPanelTab(at("a**.b-c"), null))]).toEqual([
      "a**.b-c",
      "a*.b-c",
    ])
  })

  it("should float the tab brought forward in the floating section, and put it back for one elsewhere or opened", () => {
    const layout = at("a.b**-c")
    expect([
      spell(activatePanelTab(layout, "a")),
      spell(activatePanelTab(layout, "c")),
      spell(activatePanelTab(layout, "b")),
      spell(splitPanelTab(layout, "a", "down")),
    ]).toEqual(["a**.b-c", "a.b-c", "a.b**-c", "b--a-c"])
  })

  it("should keep the focused tab floating when another tab closes or a draft swaps out", () => {
    const layout = at("a.b**-c")
    expect([
      spell(closePanelTab(layout, "a")),
      spell(closePanelTab(layout, "c")),
      spell(closePanelTab(layout, "b")),
      spell(replacePanelTab(layout, "b", "x")),
      spell(replacePanelTab(layout, "c", "x")),
    ]).toEqual(["b**-c", "a.b**", "a-c", "a.x**-c", "a.b**-x"])
  })
})

describe("focus group", () => {
  it("should float a tab opened from inside a floating one where it lands on exit, right of it", () => {
    expect([
      spell(openPanelTabBeside(at("a.b**-c"), "b", "x")),
      spell(openPanelTabBeside(at("a-b**"), "b", "x")),
      spell(openPanelTabBeside(at("a**"), "a", "x")),
    ]).toEqual(["a.b**-c.x**", "a-b**-x**", "a**-x**"])
  })

  it("should keep the rest floating when one closes, swaps out, or gives way to a tab in its section", () => {
    const layout = at("a**-c.x**")
    expect([
      spell(closePanelTab(layout, "x")),
      spell(closePanelTab(layout, "a")),
      spell(replacePanelTab(layout, "x", "y")),
      spell(activatePanelTab(layout, "c")),
    ]).toEqual(["a**-c", "c.x**", "a**-c.y**", "a**-c**.x"])
  })

  it("should put the whole group back at once, and float one tab alone when it is focused", () => {
    const layout = at("a**-x**-b")
    expect([spell(focusPanelTab(layout, null)), spell(focusPanelTab(layout, "b")), focusPanelTab(layout, "x")]).toEqual(
      ["a-x-b", "a-x-b**", layout]
    )
  })
})

describe("splitPanelTab", () => {
  it("should move a tab into a new column to the right of its own", () => {
    expect(spell(splitPanelTab(at("a.b*.c-d"), "b", "right"))).toBe("a.c-b-d")
  })

  it("should move a tab into a new section under its own", () => {
    expect(spell(splitPanelTab(at("a.b--c"), "a", "down"))).toBe("b--a--c")
  })
})

describe("dropPanelTab", () => {
  it("should add a dropped stream as a tab where it was dropped, on show", () => {
    expect([
      spell(dropPanelTab(at("a-b"), "x", { kind: "tab", of: "b", before: null })),
      spell(dropPanelTab(at("a-b.c"), "x", { kind: "tab", of: "c", before: "b" })),
    ]).toEqual(["a-b.x", "a-x*.b.c"])
  })

  it("should move an open tab rather than open it twice", () => {
    expect([
      spell(dropPanelTab(at("a.b.c"), "c", { kind: "tab", of: "c", before: "a" })),
      spell(dropPanelTab(at("a.b-c"), "b", { kind: "tab", of: "c", before: null })),
      spell(dropPanelTab(at("a-b-c"), "a", { kind: "edge", of: "c", side: "bottom" })),
      spell(dropPanelTab(at("a*.b.c"), "a", { kind: "tab", of: "c", before: null })),
    ]).toEqual(["c*.a.b", "a-c.b", "b-c--a", "b.c.a"])
  })

  it("should start a section of its own on the edge it was dropped on", () => {
    const layout = at("a-b--c")
    expect(
      (["left", "right", "top", "bottom"] as const).map((side) =>
        spell(dropPanelTab(layout, "x", { kind: "edge", of: "b", side }))
      )
    ).toEqual(["a-x-b--c", "a-b--c-x", "a-x--b--c", "a-b--x--c"])
  })

  it("should split a tab off its own section, and leave a section's only tab where it is", () => {
    const lone = at("a-b")
    expect([
      spell(dropPanelTab(at("a.b"), "b", { kind: "edge", of: "b", side: "left" })),
      spell(dropPanelTab(at("a.b"), "a", { kind: "edge", of: "a", side: "bottom" })),
      dropPanelTab(lone, "b", { kind: "edge", of: "b", side: "left" }),
    ]).toEqual(["b-a", "b--a", lone])
  })
})

describe("fitPanelRows", () => {
  const layout = at("a-b--c*--d")

  it("should keep the arrangement when every section fits down its column", () => {
    expect(fitPanelRows(layout, 3, null)).toBe(layout)
  })

  it("should fold the sections that don't fit into the last one that does, showing the last one's tab", () => {
    expect(spell(fitPanelRows(layout, 2, null))).toBe("a-b--c.d")
  })
})

describe("fitPanelLayout", () => {
  const layout = at("a-b.c*--d-e")

  it("should keep the arrangement when every column fits", () => {
    expect(fitPanelLayout(layout, 3, false, null)).toBe(layout)
  })

  it("should fold the columns that don't fit into one section showing the last one's tab", () => {
    expect(spell(fitPanelLayout(layout, 2, false, null))).toBe("a-b.c.d.e")
  })

  it("should fold everything into one section when stacked", () => {
    expect(spell(fitPanelLayout(layout, 3, true, null))).toBe("a.b.c.d.e")
  })
})

describe("followCurrentPanel", () => {
  it("should make a tab just opened current", () => {
    expect(followCurrentPanel(at("a"), at("a-x"), "a")).toBe("x")
  })

  it("should hand current to the tab now on show in its section when it is covered or closed", () => {
    expect([
      followCurrentPanel(at("a.b-c"), at("a*.b-c"), "b"),
      followCurrentPanel(at("a.b-c"), at("a-c"), "b"),
    ]).toEqual(["a", "a"])
  })

  it("should hand current to the section before its own when its whole section closed", () => {
    expect([
      followCurrentPanel(at("a-b"), at("a"), "b"),
      followCurrentPanel(at("a-b--c-d"), at("a-b-d"), "c"),
      followCurrentPanel(at("a-b"), at("b"), "a"),
    ]).toEqual(["a", "b", "b"])
  })
})

describe("the route's stream pane", () => {
  const page = (path: string, panel: string | null = null) => fullPanelLayout(path, at(panel))
  const query = (layout: PanelLayout, path: string) => spell(canonicalPanelLayout(layout, path))

  it("should put the route's stream in a first column of its own when the panel param doesn't place it", () => {
    expect([
      spell(page("A")),
      spell(page("A", "B")),
      spell(page("A", "B--C.D")),
      spell(page("A", "B**.C")),
      fullPanelLayout(null, at("B")),
    ]).toEqual(["A", "A-B", "A-B--C.D", "A-B**.C", at("B")])
  })

  it("should take the arrangement as written when the panel param places the route's stream", () => {
    expect([spell(page("A", "A.B")), spell(page("B", "A-B")), spell(page("A", "B--A"))]).toEqual(["A.B", "A-B", "B--A"])
  })

  it("should move the first column into the panel param when the route names another pane", () => {
    const layout = page("A", "B")
    expect([query(layout, "B"), query(layout, "A")]).toEqual(["A-B", "B"])
  })

  it("should name the pane current after the route's stream closes when it is a stream", () => {
    const prev = page("A", "B-C")
    expect([
      routePaneAfter(prev, closePanelTab(prev, "A"), "A", "A"),
      routePaneAfter(prev, closePanelTab(prev, "A"), "A", "C"),
    ]).toEqual(["B", "C"])
  })

  it("should read the pane a whole-arrangement link brings up when its route moves, it adds a pane or it brings one forward", () => {
    const current = page("A", "B*.C")
    expect([
      linkedPanelOf(current, "A", page("T", "A-B*.C-T"), "T"),
      linkedPanelOf(current, "A", page("A", "B*.C-draft:A:msg_1"), "A"),
      linkedPanelOf(current, "A", page("A", "B.C"), "A"),
      linkedPanelOf(current, "A", page("B", "A-B*.C"), "B"),
    ]).toEqual(["T", "draft:A:msg_1", "C", "B"])
  })
})

describe("tabsBeside", () => {
  const ids = ["A", "B", "C", "D"]

  it("should take the tabs around, before, after or including a tab, in order", () => {
    expect({
      others: tabsBeside(ids, "B", "others"),
      before: tabsBeside(ids, "B", "before"),
      after: tabsBeside(ids, "B", "after"),
      all: tabsBeside(ids, "B", "all"),
    }).toEqual({ others: ["A", "C", "D"], before: ["A"], after: ["C", "D"], all: ["A", "B", "C", "D"] })
  })
})
