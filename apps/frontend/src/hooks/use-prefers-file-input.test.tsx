import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { renderHook } from "@testing-library/react"
import { createElement, type ReactNode } from "react"
import { describe, expect, it } from "vitest"
import type { WorkspaceBootstrap } from "@threahq/types"
import { workspaceKeys } from "./use-workspaces"
import { usePrefersFileInput } from "./use-prefers-file-input"

function prefersInput(largeUploads: "on" | "off", touch: boolean): boolean {
  const queryClient = new QueryClient()
  queryClient.setQueryData(workspaceKeys.bootstrap("ws_1"), {
    featureFlags: { workspace: {}, user: { largeUploads } },
  } as unknown as WorkspaceBootstrap)
  const wrapper = ({ children }: { children: ReactNode }) =>
    createElement(QueryClientProvider, { client: queryClient }, children)
  return renderHook(() => usePrefersFileInput("ws_1", touch), { wrapper }).result.current
}

describe("usePrefersFileInput", () => {
  it("should use the handle picker only when large uploads are on and the device is not touch-first", () => {
    expect({
      off: prefersInput("off", false),
      on: prefersInput("on", false),
      onTouch: prefersInput("on", true),
    }).toEqual({ off: true, on: false, onTouch: true })
  })
})
