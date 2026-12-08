import { describe, expect, it } from "vitest"
import { fireEvent, render } from "@/test"
import { WorkspaceIcon } from "./workspace-icon"

const KEY = "avatars/ws_1/workspace/123"

function image(container: HTMLElement) {
  return container.querySelector("img")
}

function logo(container: HTMLElement) {
  return container.querySelector("svg")
}

describe("WorkspaceIcon", () => {
  it("should render the image for a key at the right file size", () => {
    const small = render(<WorkspaceIcon workspaceId="ws_1" iconKey={KEY} size={24} />)
    const large = render(<WorkspaceIcon workspaceId="ws_1" iconKey={KEY} size={40} />)

    expect({
      small: image(small.container)?.getAttribute("src"),
      large: image(large.container)?.getAttribute("src"),
    }).toEqual({
      small: "/api/workspaces/ws_1/icon/123.64.webp",
      large: "/api/workspaces/ws_1/icon/123.256.webp",
    })
  })

  it("should fall back to the Threa logo when the image fails to load", () => {
    const { container, rerender } = render(<WorkspaceIcon workspaceId="ws_1" iconKey={KEY} size={24} />)

    fireEvent.error(image(container)!)
    const afterError = { logo: logo(container) !== null, image: image(container) }
    rerender(<WorkspaceIcon workspaceId="ws_1" iconKey="avatars/ws_1/workspace/456" size={24} />)

    expect({ afterError, nextKey: image(container)?.getAttribute("src") }).toEqual({
      afterError: { logo: true, image: null },
      nextKey: "/api/workspaces/ws_1/icon/456.64.webp",
    })
  })
})
