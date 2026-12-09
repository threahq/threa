import { beforeEach, describe, expect, it, vi } from "vitest"
import { renderHook } from "@testing-library/react"
import { useUnreadDivider, isDividerReadPast } from "./use-unread-divider"
import * as useScrollToElementModule from "./use-scroll-to-element"

beforeEach(() => {
  vi.restoreAllMocks()
  vi.spyOn(useScrollToElementModule, "useScrollToElement").mockImplementation(
    (() => undefined) as unknown as typeof useScrollToElementModule.useScrollToElement
  )
})

function anchorsOf(events: readonly { id: string }[]): Set<string> {
  return new Set(events.map((event) => event.id))
}

function makeMessageEvent(id: string, actorId: string, sequence = id.replace(/^\D+/, "")) {
  return {
    id,
    streamId: "stream_1",
    sequence,
    eventType: "message_created",
    payload: { messageId: `msg_${id}` },
    actorId,
    actorType: "user",
    createdAt: new Date().toISOString(),
  } as const
}

describe("useUnreadDivider", () => {
  it("does not latch a divider until the read position is resolved", () => {
    const events = [makeMessageEvent("event_1", "other")]
    const { result, rerender } = renderHook(
      ({ readStateResolved, lastReadSequence }: { readStateResolved: boolean; lastReadSequence: bigint | null }) =>
        useUnreadDivider({
          events,
          lastReadSequence,
          currentUserId: "me",
          anchorableEventIds: anchorsOf(events),
          streamId: "stream_1",
          readStateResolved,
        }),
      { initialProps: { readStateResolved: false, lastReadSequence: null as bigint | null } }
    )

    expect(result.current.firstUnreadEventId).toBeUndefined()
    expect(result.current.dividerEventId).toBeUndefined()

    rerender({ readStateResolved: true, lastReadSequence: 1n })
    expect(result.current.dividerEventId).toBeUndefined()
  })

  it("keeps the divider in place after the stream becomes read", () => {
    const events = [makeMessageEvent("event_1", "other"), makeMessageEvent("event_2", "other")]

    const { result, rerender } = renderHook(
      ({ lastReadSequence }: { lastReadSequence: bigint | null }) =>
        useUnreadDivider({
          events,
          lastReadSequence,
          currentUserId: "me",
          anchorableEventIds: anchorsOf(events),
          streamId: "stream_1",
          readStateResolved: true,
        }),
      {
        initialProps: { lastReadSequence: null as bigint | null },
      }
    )

    rerender({ lastReadSequence: null })
    expect(result.current.dividerEventId).toBe("event_1")

    rerender({ lastReadSequence: 2n })
    expect(result.current.firstUnreadEventId).toBeUndefined()
    expect(result.current.dividerEventId).toBe("event_1")
  })

  it("moves the divider up when an earlier message is marked unread", () => {
    const events = [
      makeMessageEvent("event_1", "other"),
      makeMessageEvent("event_2", "other"),
      makeMessageEvent("event_3", "other"),
      makeMessageEvent("event_4", "other"),
    ]
    const { result, rerender } = renderHook(
      ({ lastReadSequence }: { lastReadSequence: bigint | null }) =>
        useUnreadDivider({
          events,
          lastReadSequence,
          currentUserId: "me",
          anchorableEventIds: anchorsOf(events),
          streamId: "stream_1",
          readStateResolved: true,
        }),
      { initialProps: { lastReadSequence: 3n as bigint | null } }
    )

    expect(result.current.dividerEventId).toBe("event_4")

    rerender({ lastReadSequence: 1n })
    expect(result.current.dividerEventId).toBe("event_2")
  })

  it("re-latches at the new stream's first unread when switching streams", () => {
    const { result, rerender } = renderHook(
      ({ streamId, events }: { streamId: string; events: ReturnType<typeof makeMessageEvent>[] }) =>
        useUnreadDivider({
          events,
          lastReadSequence: null,
          currentUserId: "me",
          anchorableEventIds: anchorsOf(events),
          streamId,
          readStateResolved: true,
        }),
      { initialProps: { streamId: "stream_1", events: [makeMessageEvent("event_1", "other")] } }
    )

    expect(result.current.dividerEventId).toBe("event_1")

    rerender({ streamId: "stream_2", events: [makeMessageEvent("event_9", "other")] })
    expect(result.current.dividerEventId).toBe("event_9")
  })

  it("latches off scroll-to-first-unread once a stream is deep-linked, even after the ?m= param clears", () => {
    const events = [makeMessageEvent("event_1", "other"), makeMessageEvent("event_2", "other")]
    const enabledCalls: (boolean | undefined)[] = []
    vi.spyOn(useScrollToElementModule, "useScrollToElement").mockImplementation(((
      options: { enabled?: boolean } = {}
    ) => {
      enabledCalls.push(options.enabled)
      return undefined
    }) as unknown as typeof useScrollToElementModule.useScrollToElement)

    const lastEnabled = () => enabledCalls[enabledCalls.length - 1]

    const { rerender } = renderHook(
      ({ highlightMessageId, streamId }: { highlightMessageId: string | null; streamId: string }) =>
        useUnreadDivider({
          events,
          lastReadSequence: null,
          currentUserId: "me",
          anchorableEventIds: anchorsOf(events),
          streamId,
          highlightMessageId,
          readStateResolved: true,
        }),
      { initialProps: { highlightMessageId: "msg_event_1" as string | null, streamId: "stream_1" } }
    )

    expect(lastEnabled()).toBe(false)

    rerender({ highlightMessageId: null, streamId: "stream_1" })
    expect(lastEnabled()).toBe(false)

    rerender({ highlightMessageId: null, streamId: "stream_2" })
    expect(lastEnabled()).toBe(true)
  })

  it("re-latches forward at the first blurred-arrival after the session latch was consumed", () => {
    const { result, rerender } = renderHook(
      ({
        events,
        lastReadSequence,
        isAttentive,
      }: {
        events: ReturnType<typeof makeMessageEvent>[]
        lastReadSequence: bigint | null
        isAttentive: boolean
      }) =>
        useUnreadDivider({
          events,
          lastReadSequence,
          currentUserId: "me",
          anchorableEventIds: anchorsOf(events),
          streamId: "stream_1",
          readStateResolved: true,
          isAttentive,
        }),
      {
        initialProps: {
          events: [makeMessageEvent("event_1", "other"), makeMessageEvent("event_2", "other")],
          lastReadSequence: null as bigint | null,
          isAttentive: true,
        },
      }
    )

    expect(result.current.dividerEventId).toBe("event_1")
    rerender({
      events: [makeMessageEvent("event_1", "other"), makeMessageEvent("event_2", "other")],
      lastReadSequence: 2n,
      isAttentive: true,
    })
    expect(result.current.dividerEventId).toBe("event_1")

    const withBlurredArrival = [
      makeMessageEvent("event_1", "other"),
      makeMessageEvent("event_2", "other"),
      makeMessageEvent("event_3", "other"),
    ]
    rerender({ events: withBlurredArrival, lastReadSequence: 2n, isAttentive: false })
    expect(result.current.dividerEventId).toBe("event_3")

    rerender({ events: withBlurredArrival, lastReadSequence: 2n, isAttentive: true })
    expect(result.current.dividerEventId).toBe("event_3")
    expect(isDividerReadPast(withBlurredArrival, "event_3", 2n)).toBe(false)

    rerender({ events: withBlurredArrival, lastReadSequence: 3n, isAttentive: true })
    expect(result.current.dividerEventId).toBe("event_3")
    expect(isDividerReadPast(withBlurredArrival, "event_3", 3n)).toBe(true)
  })

  it("does NOT move the divider forward while the viewer is attentive", () => {
    const { result, rerender } = renderHook(
      ({
        events,
        lastReadSequence,
      }: {
        events: ReturnType<typeof makeMessageEvent>[]
        lastReadSequence: bigint | null
      }) =>
        useUnreadDivider({
          events,
          lastReadSequence,
          currentUserId: "me",
          anchorableEventIds: anchorsOf(events),
          streamId: "stream_1",
          readStateResolved: true,
          isAttentive: true,
        }),
      {
        initialProps: {
          events: [makeMessageEvent("event_1", "other")],
          lastReadSequence: null as bigint | null,
        },
      }
    )

    expect(result.current.dividerEventId).toBe("event_1")
    rerender({ events: [makeMessageEvent("event_1", "other")], lastReadSequence: 1n })

    rerender({
      events: [makeMessageEvent("event_1", "other"), makeMessageEvent("event_2", "other")],
      lastReadSequence: 1n,
    })
    expect(result.current.dividerEventId).toBe("event_1")
  })

  it("does not latch on the viewer's own message arriving while blurred", () => {
    const readEvents = [makeMessageEvent("event_1", "other")]
    const { result, rerender } = renderHook(
      ({ events, isAttentive }: { events: ReturnType<typeof makeMessageEvent>[]; isAttentive: boolean }) =>
        useUnreadDivider({
          events,
          lastReadSequence: 1n,
          currentUserId: "me",
          anchorableEventIds: anchorsOf(events),
          streamId: "stream_1",
          readStateResolved: true,
          isAttentive,
        }),
      { initialProps: { events: readEvents, isAttentive: true } }
    )

    rerender({ events: [...readEvents, makeMessageEvent("event_2", "me")], isAttentive: false })
    expect(result.current.dividerEventId).toBeUndefined()
  })

  it("skips an unread event that renders no row and anchors on the next one that does", () => {
    const events = [
      { ...makeMessageEvent("event_1", "other"), eventType: "command_dispatched" as const },
      makeMessageEvent("event_2", "other"),
    ]
    const { result } = renderHook(() =>
      useUnreadDivider({
        events,
        lastReadSequence: null,
        currentUserId: "me",
        anchorableEventIds: new Set(["event_2"]),
        streamId: "stream_1",
        readStateResolved: true,
      })
    )

    expect(result.current.dividerEventId).toBe("event_2")
  })

  it("treats a null frontier as never-read and anchors on the first loaded row", () => {
    const events = [makeMessageEvent("event_a", "other", "100"), makeMessageEvent("event_b", "other", "150")]
    const { result } = renderHook(() =>
      useUnreadDivider({
        events,
        lastReadSequence: null,
        currentUserId: "me",
        anchorableEventIds: anchorsOf(events),
        streamId: "stream_1",
        readStateResolved: true,
      })
    )

    expect(result.current.dividerEventId).toBe("event_a")
  })

  it("does not anchor on the viewer's own pending event with a placeholder sequence", () => {
    const events = [
      makeMessageEvent("event_a", "other", "100"),
      makeMessageEvent("event_pending", "me", String(Date.now())),
    ]
    const { result } = renderHook(() =>
      useUnreadDivider({
        events,
        lastReadSequence: 100n,
        currentUserId: "me",
        anchorableEventIds: anchorsOf(events),
        streamId: "stream_1",
        readStateResolved: true,
      })
    )

    expect(result.current.dividerEventId).toBeUndefined()
  })
})
