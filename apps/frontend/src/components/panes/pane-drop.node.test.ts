import { describe, expect, it, vi } from "vitest"
import type { DragEvent } from "react"
import { fileHandleFor } from "@/lib/uploads/file-handles"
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
