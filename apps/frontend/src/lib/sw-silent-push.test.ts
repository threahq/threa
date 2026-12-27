import { describe, expect, it, vi } from "vitest"
import { SW_MSG_IS_MESSAGE_READ } from "./sw-messages"
import { allowsSilentPushWhileVisible, dropsSubscriptionOnSilentPush, visiblePageConfirmsRead } from "./sw-silent-push"

const MESSAGE = { workspaceId: "ws_1", streamId: "stream_1", messageId: "msg_1", workosUserId: "user_1" }
const TIMEOUT_MS = 20

function page(reply: boolean | undefined, visibilityState: DocumentVisibilityState = "visible") {
  return {
    visibilityState,
    postMessage: vi.fn((_message: unknown, [port]: Transferable[]) => {
      if (reply !== undefined) (port as MessagePort).postMessage(reply)
    }),
  }
}

describe("silent push rules per browser", () => {
  it.each([
    [
      "Chrome Android",
      "Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0.0.0 Mobile Safari/537.36",
      true,
      false,
    ],
    [
      "Edge",
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0.0.0 Safari/537.36 Edg/159.0.0.0",
      true,
      false,
    ],
    [
      "Safari",
      "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15",
      false,
      true,
    ],
    [
      "iOS home screen app",
      "Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148",
      false,
      true,
    ],
    [
      "Chrome iOS",
      "Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/159.0.0.0 Mobile/15E148 Safari/604.1",
      false,
      true,
    ],
    ["Firefox desktop", "Mozilla/5.0 (X11; Linux x86_64; rv:150.0) Gecko/20100101 Firefox/150.0", false, false],
    ["Firefox Android", "Mozilla/5.0 (Android 16; Mobile; rv:150.0) Gecko/150.0 Firefox/150.0", false, false],
  ])("should pick the rules for %s", (_name, userAgent, allowsWhileVisible, dropsSubscription) => {
    expect({
      allowsWhileVisible: allowsSilentPushWhileVisible(userAgent),
      dropsSubscription: dropsSubscriptionOnSilentPush(userAgent),
    }).toEqual({ allowsWhileVisible, dropsSubscription })
  })
})

describe("visiblePageConfirmsRead", () => {
  const confirms = (...pages: ReturnType<typeof page>[]) => visiblePageConfirmsRead(pages, MESSAGE, TIMEOUT_MS)

  it("should confirm when any visible page says the message is read", async () => {
    const unread = page(false)
    const read = page(true)

    expect(await confirms(unread, read)).toBe(true)
    expect(read.postMessage.mock.calls[0]![0]).toEqual({ type: SW_MSG_IS_MESSAGE_READ, message: MESSAGE })
  })

  it.each([
    ["the page says it is unread", page(false)],
    ["the page never answers", page(undefined)],
    ["the page is hidden", page(true, "hidden")],
  ])("should not confirm when %s", async (_name, client) => {
    expect(await confirms(client)).toBe(false)
  })

  it("should not confirm when no page is open", async () => {
    expect(await confirms()).toBe(false)
  })
})
