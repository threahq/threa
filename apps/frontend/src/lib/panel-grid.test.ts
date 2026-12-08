import { describe, it, expect } from "vitest"
import {
  carriedPanelSizes,
  compilePanelGrid,
  defaultPanelGridSizes,
  droppedPanelSizes,
  panelColumnWidths,
  sectionSizes,
} from "./panel-grid"
import { dropPanelTab, parsePanelLayout, type PaneEdge } from "./panel-tabs"

describe("compilePanelGrid", () => {
  it("should place each column in its own track when there are several", () => {
    expect(compilePanelGrid(defaultPanelGridSizes(parsePanelLayout("a-b")))).toEqual({
      rows: "minmax(0,1fr)",
      areas: [["1 / 1 / 2 / 2"], ["1 / 2 / 2 / 3"]],
    })
  })

  it("should cut rows at every column's section edges when columns stack differently", () => {
    expect(
      compilePanelGrid({
        columns: [1, 1],
        rows: [
          [1, 1],
          [1, 3],
        ],
      })
    ).toEqual({
      rows: "minmax(0,0.25fr) minmax(0,0.25fr) minmax(0,0.5fr)",
      areas: [
        ["1 / 1 / 3 / 2", "3 / 1 / 4 / 2"],
        ["1 / 2 / 2 / 3", "2 / 2 / 4 / 3"],
      ],
    })
  })
})

describe("panelColumnWidths", () => {
  it("should give the column being read the larger share when a panel opened beside another panel", () => {
    expect(panelColumnWidths(defaultPanelGridSizes(parsePanelLayout("m-a-b")).columns.slice(1), 960)).toEqual([
      560, 400,
    ])
  })
})

describe("sectionSizes", () => {
  it("should hold a section at the minimum when a smaller window would squeeze it past it", () => {
    expect(sectionSizes([240, 680], 600, 240)).toEqual([240, 360])
  })
})

describe("carriedPanelSizes", () => {
  const carry = (before: string, sizes: { columns: number[]; rows: number[][] }, after: string) =>
    carriedPanelSizes(parsePanelLayout(before), sizes, parsePanelLayout(after))

  it("should keep a column's width when a section in it closes", () => {
    expect(carry("m-a--b-c", { columns: [1, 0.5, 2], rows: [[1], [1, 3], [1]] }, "m-a-c")).toEqual({
      columns: [1, 0.5, 2],
      rows: [[1], [1], [1]],
    })
  })

  it("should give a section opened in a column the mean of the shares already there", () => {
    expect(carry("m-a--b-c", { columns: [1, 0.5, 2], rows: [[1], [1, 3], [1]] }, "m-a--b--d-c")).toEqual({
      columns: [1, 0.5, 2],
      rows: [[1], [1, 3, 2], [1]],
    })
  })

  it("should share a section's height between the sections it splits into", () => {
    expect(carry("m-a--b.c", { columns: [1, 2], rows: [[1], [1, 3]] }, "m-a--b--c")).toEqual({
      columns: [1, 2],
      rows: [[1], [1, 1.5, 1.5]],
    })
  })
})

describe("droppedPanelSizes", () => {
  const drop = (layout: string, widths: number[], rows: number[][], id: string, of: string, side: PaneEdge) => {
    const before = parsePanelLayout(layout)
    return droppedPanelSizes(before, widths, rows, dropPanelTab(before, id, { kind: "edge", of, side }), id, side)
  }

  it("should give a pane dropped beside the page alone the half of it its zone showed", () => {
    expect(drop("m", [1000], [[1]], "x", "m", "right")).toEqual({ columns: [500, 500], rows: [[1], [1]] })
  })

  it("should let a tab moved out of its own column keep its width, and the one it lands beside keep its own", () => {
    expect(drop("m-a-b", [400, 350, 250], [[1], [1], [1]], "b", "a", "left")).toEqual({
      columns: [400, 250, 350],
      rows: [[1], [1], [1]],
    })
  })

  it("should halve the section a pane is dropped under and keep the rest of its column", () => {
    expect(drop("m-a--c", [500, 500], [[1], [2, 1]], "x", "a", "bottom")).toEqual({
      columns: [500, 500],
      rows: [[1], [1, 1, 1]],
    })
  })
})
