import { describe, expect, it } from "vitest"
import backendPackage from "../../../../backend/package.json" with { type: "json" }
import frontendPackage from "../../../package.json" with { type: "json" }

describe("YjsCollaboration y-prosemirror pin", () => {
  it("should match the backend's exact y-prosemirror pin when the frontend declares its version", () => {
    const frontend = frontendPackage.dependencies["y-prosemirror"]
    expect({ frontend, exact: /^\d+\.\d+\.\d+$/.test(frontend) }).toEqual({
      frontend: backendPackage.dependencies["y-prosemirror"],
      exact: true,
    })
  })
})
