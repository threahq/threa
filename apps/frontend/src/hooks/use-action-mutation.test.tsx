import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { act, renderHook } from "@testing-library/react"
import { createElement, type ReactNode } from "react"
import { describe, expect, it } from "vitest"
import { useActionMutation } from "./use-action-mutation"

function wrapper({ children }: { children: ReactNode }) {
  return createElement(QueryClientProvider, { client: new QueryClient() }, children)
}

const double = async (n: number) => n * 2

function useRefusedShapes() {
  const write = (doubled: number) => doubled
  // @ts-expect-error a mutation must say how its result reaches the screen
  useActionMutation({ mutationFn: double })
  // @ts-expect-error onSuccess alone names no result path
  useActionMutation({ mutationFn: double, onSuccess: write })
  // @ts-expect-error showResult already is the success handler
  useActionMutation({ mutationFn: double, showResult: write, onSuccess: write })
  // @ts-expect-error a result is shown by its writer or by the named reason, not both
  useActionMutation({ mutationFn: double, showResult: write, resultShownBy: "the list refetch" })
}
void useRefusedShapes

describe("useActionMutation", () => {
  it("should show the result from the answer before the caller's own success handler runs", async () => {
    const calls: string[] = []
    const { result } = renderHook(
      () => useActionMutation({ mutationFn: double, showResult: (doubled, n) => calls.push(`shown ${n}→${doubled}`) }),
      { wrapper }
    )

    await act(() => result.current.mutateAsync(21, { onSuccess: () => calls.push("caller") }))

    expect(calls).toEqual(["shown 21→42", "caller"])
  })

  it("should run the success handler of a mutation whose result is shown elsewhere", async () => {
    const calls: string[] = []
    const { result } = renderHook(
      () =>
        useActionMutation({
          mutationFn: double,
          resultShownBy: "the caller navigates to the answer",
          onSuccess: (doubled) => calls.push(`after ${doubled}`),
        }),
      { wrapper }
    )

    await act(() => result.current.mutateAsync(4))

    expect(calls).toEqual(["after 8"])
  })
})
