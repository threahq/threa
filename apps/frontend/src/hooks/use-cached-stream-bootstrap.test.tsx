import { describe, expect, it, vi } from "vitest"
import { act, renderHook, waitFor } from "@testing-library/react"
import type { ReactNode } from "react"
import { QueryClient, QueryClientProvider, useQuery } from "@tanstack/react-query"
import type { StreamBootstrap } from "@threahq/types"
import { useCachedStreamBootstrap } from "./use-cached-stream-bootstrap"
import { streamKeys } from "./use-streams"

function bootstrap(name: string): StreamBootstrap {
  return { stream: { id: "stream_1", displayName: name } } as unknown as StreamBootstrap
}

describe("useCachedStreamBootstrap", () => {
  it("should refetch through the stream view's queryFn when the bootstrap is invalidated while this hook is mounted", async () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
    )
    const key = streamKeys.bootstrap("ws_1", "stream_1")
    const streamViewQueryFn = vi
      .fn()
      .mockResolvedValueOnce(bootstrap("first"))
      .mockResolvedValueOnce(bootstrap("second"))

    const { result } = renderHook(
      () => {
        useQuery({ queryKey: key, queryFn: streamViewQueryFn })
        return useCachedStreamBootstrap("ws_1", "stream_1")
      },
      { wrapper }
    )
    await waitFor(() => expect(result.current).toEqual(bootstrap("first")))

    await act(() => queryClient.invalidateQueries({ queryKey: key }))

    await waitFor(() => expect(result.current).toEqual(bootstrap("second")))
    expect(streamViewQueryFn).toHaveBeenCalledTimes(2)
  })
})
