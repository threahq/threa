import { describe, expect, it } from "vitest"
import backendPackage from "../../../../backend/package.json" with { type: "json" }
import frontendPackage from "../../../package.json" with { type: "json" }

describe("YjsCollaboration y-prosemirror pin", () => {
  it("should pin the exact y-prosemirror version the backend parses the fragment with", () => {
    const frontend = frontendPackage.dependencies["y-prosemirror"]
    expect({ frontend, exact: /^\d+\.\d+\.\d+$/.test(frontend) }).toEqual({
      frontend: backendPackage.dependencies["y-prosemirror"],
      exact: true,
    })
  })
})
