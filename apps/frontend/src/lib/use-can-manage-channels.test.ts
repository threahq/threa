import { afterEach, describe, expect, it, vi } from "vitest"
import { renderHook } from "@testing-library/react"
import { WORKSPACE_ROLE_SLUGS, type WorkspaceRoleSlug } from "@threahq/types"
import type { CachedWorkspaceUser } from "@/db"
import * as authModule from "@/auth"
import * as workspaceStoreModule from "@/stores/workspace-store"
import { useCanManageChannels } from "./use-can-manage-channels"

function canManage(viewerRole: WorkspaceRoleSlug | null) {
  vi.spyOn(authModule, "useOptionalUser").mockReturnValue({ id: "workos_1" } as ReturnType<
    typeof authModule.useOptionalUser
  >)
  vi.spyOn(workspaceStoreModule, "useWorkspaceUsers").mockReturnValue(
    viewerRole === null ? [] : [{ id: "usr_1", workosUserId: "workos_1", role: viewerRole } as CachedWorkspaceUser]
  )
  return renderHook(() => useCanManageChannels("ws_1")).result.current
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe("useCanManageChannels", () => {
  it("should answer from the stored viewer row's role", () => {
    expect({
      member: canManage(WORKSPACE_ROLE_SLUGS.MEMBER),
      guest: canManage(WORKSPACE_ROLE_SLUGS.GUEST),
      unknownViewer: canManage(null),
    }).toEqual({ member: true, guest: false, unknownViewer: false })
  })
})
