import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { act, render, waitFor } from "@testing-library/react"
import * as hooks from "@/hooks"
import { stubImageLoading } from "@/test"
import { avatarShape } from "@/components/ui/avatar"
import { ActorAvatar } from "./actor-avatar"

describe("ActorAvatar persona branch", () => {
  beforeEach(() => {
    stubImageLoading()
  })
  afterEach(() => vi.unstubAllGlobals())

  it("renders the resolved avatar image (custom persona images must reach the timeline)", async () => {
    vi.spyOn(hooks, "useActors").mockReturnValue({
      getActorAvatar: () => ({
        fallback: "🐹",
        slug: "stefan",
        avatarUrl: "/api/workspaces/ws_1/personas/persona_1/avatar/123.64.webp",
      }),
    } as unknown as ReturnType<typeof hooks.useActors>)

    const { container } = render(<ActorAvatar actorId="persona_1" actorType="persona" workspaceId="ws_1" />)

    await waitFor(() => {
      const img = container.querySelector("img")
      expect(img).toHaveAttribute("src", "/api/workspaces/ws_1/personas/persona_1/avatar/123.64.webp")
    })
  })
})

describe("ActorAvatar status expiry", () => {
  afterEach(() => vi.useRealTimers())

  it("drops a status badge when it expires, without a parent re-render", () => {
    vi.useFakeTimers()
    const expiresAt = new Date(Date.now() + 60_000).toISOString()
    vi.spyOn(hooks, "useActors").mockReturnValue({
      getActorAvatar: () => ({
        fallback: "KR",
        status: Date.now() < Date.parse(expiresAt) ? { emoji: "🌴", text: "Away", expiresAt } : undefined,
      }),
    } as unknown as ReturnType<typeof hooks.useActors>)

    const { queryByRole } = render(<ActorAvatar actorId="usr_1" actorType="user" workspaceId="ws_1" />)
    expect(queryByRole("img", { name: "🌴", hidden: true })).toBeInTheDocument()

    act(() => vi.advanceTimersByTime(60_000))
    expect(queryByRole("img", { name: "🌴", hidden: true })).not.toBeInTheDocument()
  })
})

describe("ActorAvatar shape", () => {
  it.each([
    ["user", "person"],
    ["persona", "agent"],
    ["bot", "agent"],
    ["system", "agent"],
  ] as const)("draws a %s as a %s, whatever className the caller passes", (actorType, kind) => {
    vi.spyOn(hooks, "useActors").mockReturnValue({
      getActorAvatar: () => ({ fallback: "AB", slug: "ariadne" }),
    } as unknown as ReturnType<typeof hooks.useActors>)

    const { container } = render(
      <ActorAvatar actorId="actor_1" actorType={actorType} workspaceId="ws_1" className="rounded-none" />
    )

    expect((container.firstElementChild as HTMLElement).style.borderRadius).toBe(avatarShape(kind).borderRadius)
  })
})
