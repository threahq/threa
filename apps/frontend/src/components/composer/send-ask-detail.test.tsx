import { afterEach, describe, expect, it, vi } from "vitest"
import { fireEvent, render, screen } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import * as workspaceStoreModule from "@/stores/workspace-store"
import { SendAskDetail } from "./send-ask-detail"

const COPY = {
  full: "Ada can't open this link",
  short: "Ada can't open it",
  alternative: null,
  primary: { full: "Send anyway", short: "Send" },
}

function emptyWorkspaceCache() {
  vi.spyOn(workspaceStoreModule, "useWorkspaceUsers").mockReturnValue(
    [] as unknown as ReturnType<typeof workspaceStoreModule.useWorkspaceUsers>
  )
  vi.spyOn(workspaceStoreModule, "useWorkspaceStreams").mockReturnValue(
    [] as unknown as ReturnType<typeof workspaceStoreModule.useWorkspaceStreams>
  )
}

describe("SendAskDetail", () => {
  afterEach(() => {
    vi.restoreAllMocks()
    document.body.removeAttribute("style")
  })

  it("keeps presses inside the popover out of the composer's focus guard, and lists no one it can't name", async () => {
    emptyWorkspaceCache()
    render(
      <div onMouseDown={(event) => event.preventDefault()}>
        <SendAskDetail
          workspaceId="ws_1"
          tone="unreachable"
          lead={{ streamId: "stream_src", count: 3, sampleUserIds: ["usr_unknown"] }}
          copy={COPY}
          compact={false}
          onPrimary={() => {}}
        >
          Ada can't open it
        </SendAskDetail>
      </div>
    )
    await userEvent.click(screen.getByTestId("send-ask-detail-trigger"))
    const detail = await screen.findByTestId("send-ask-detail")

    expect({
      pressKeptDefault: fireEvent.mouseDown(detail.querySelector("p")!),
      list: detail.querySelector("ul"),
    }).toEqual({ pressKeptDefault: true, list: null })
  })
})
