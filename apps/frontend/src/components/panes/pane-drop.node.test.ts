import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { DragEvent } from "react"
import { fileHandleFor } from "@/lib/uploads/file-handles"
import { STREAM_DRAG_TYPE } from "@/lib/stream-drag"
import { paneDropZone, paneDropZoneAt } from "./pane-drop"

type PaneDropState = NonNullable<Parameters<typeof paneDropZone>[0]>

describe("paneDropZone", () => {
  it("should remember the handle of a file dropped on the pane", async () => {
    const file = new File(["a"], "a.txt")
    const handle = { kind: "file", name: "a.txt" } as unknown as FileSystemFileHandle
    const attach = vi.fn()
    const drops = {
      hover: () => {},
      attachTargetIn: () => ({ id: "composer", root: () => null, attach }),
    } as unknown as PaneDropState
    const pane = {}
    const event = {
      defaultPrevented: false,
      preventDefault: () => {},
      target: { closest: () => null },
      currentTarget: pane,
      dataTransfer: {
        types: ["Files"],
        files: [file],
        items: [{ kind: "file", getAsFileSystemHandle: async () => handle }],
      },
    } as unknown as DragEvent<HTMLElement>

    paneDropZone(drops, "stream_1", [])!.onDrop(event)

    expect({ attached: attach.mock.calls, handle: await fileHandleFor(file) }).toEqual({
      attached: [[[file]]],
      handle,
    })
  })
})

describe("paneDropZone drag over", () => {
  beforeEach(() => vi.stubGlobal("Element", class {}))
  afterEach(() => vi.unstubAllGlobals())

  function dragOver(types: string[]) {
    const hover = vi.fn()
    const attachTargetIn = vi.fn(() => null)
    const drops = { hover, refuses: () => false, attachTargetIn } as unknown as PaneDropState
    const dataTransfer = { types, dropEffect: "none" }
    const pane = { dataset: {}, getBoundingClientRect: () => ({ left: 0, top: 0, width: 400, height: 400 }) }
    const event = {
      defaultPrevented: false,
      preventDefault: () => {},
      target: { closest: () => null },
      currentTarget: pane,
      clientX: 200,
      clientY: 200,
      dataTransfer,
    } as unknown as DragEvent<HTMLElement>
    paneDropZone(drops, "stream_1", [])!.onDragOver(event)
    return {
      hovered: hover.mock.calls,
      attachLookups: attachTargetIn.mock.calls.length,
      dropEffect: dataTransfer.dropEffect,
    }
  }

  it("should treat a tab drag carrying Files as a pane, and answer link for a bare uri-list drag, when dragged over a pane", () => {
    const tab = { drop: { kind: "tab", of: "stream_1", before: null }, via: "pane", of: "stream_1" }
    expect({
      sidebarRowWithAvatar: dragOver([STREAM_DRAG_TYPE, "Files"]),
      link: dragOver(["text/uri-list"]),
    }).toEqual({
      sidebarRowWithAvatar: { hovered: [[tab]], attachLookups: 0, dropEffect: "move" },
      link: { hovered: [[tab]], attachLookups: 0, dropEffect: "link" },
    })
  })
})

const box = { left: 100, top: 0, width: 400, height: 800 }
const ALL = ["left", "right", "top", "bottom"] as const

describe("paneDropZoneAt", () => {
  it("should pick the nearest offered edge within its band, else the centre", () => {
    expect([
      paneDropZoneAt(box, 120, 400, ALL),
      paneDropZoneAt(box, 490, 400, ALL),
      paneDropZoneAt(box, 300, 20, ALL),
      paneDropZoneAt(box, 300, 790, ALL),
      paneDropZoneAt(box, 300, 400, ALL),
      paneDropZoneAt(box, 110, 10, ALL),
    ]).toEqual(["left", "right", "top", "bottom", "centre", "top"])
  })

  it("should read an edge that isn't offered as the centre", () => {
    expect([
      paneDropZoneAt(box, 120, 400, ["top", "bottom"]),
      paneDropZoneAt(box, 490, 400, ["right"]),
      paneDropZoneAt(box, 300, 20, []),
    ]).toEqual(["centre", "right", "centre"])
  })
})
