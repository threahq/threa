import { describe, it, expect, vi } from "vitest"
import { renderHook } from "@testing-library/react"
import { useConversationMembershipHeal } from "./use-conversation-membership-heal"

describe("useConversationMembershipHeal", () => {
  it("refetches once when the newest own message is unmapped, then not again after it maps", () => {
    const refetch = vi.fn()
    const props = {
      enabled: true,
      latestOwnMessageId: "msg_1",
      conversationIdByMessageId: new Map<string, string>(),
      refetch,
    }
    const { rerender } = renderHook((p) => useConversationMembershipHeal(p), { initialProps: props })

    expect(refetch).toHaveBeenCalledTimes(1)

    rerender({ ...props, conversationIdByMessageId: new Map<string, string>() })
    expect(refetch).toHaveBeenCalledTimes(1)

    rerender({ ...props, conversationIdByMessageId: new Map([["msg_1", "conv_a"]]) })
    expect(refetch).toHaveBeenCalledTimes(1)
  })

  it("re-arms for a newer own message", () => {
    const refetch = vi.fn()
    const { rerender } = renderHook((p) => useConversationMembershipHeal(p), {
      initialProps: {
        enabled: true,
        latestOwnMessageId: "msg_1" as string | null,
        conversationIdByMessageId: new Map([["msg_1", "conv_a"]]) as ReadonlyMap<string, string>,
        refetch,
      },
    })
    expect(refetch).toHaveBeenCalledTimes(0)

    rerender({
      enabled: true,
      latestOwnMessageId: "msg_2",
      conversationIdByMessageId: new Map([["msg_1", "conv_a"]]),
      refetch,
    })
    expect(refetch).toHaveBeenCalledTimes(1)
  })
})
