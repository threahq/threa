import { getWorkspaceIconUrl, workspaceIconTileFor } from "@threahq/types"

type WorkspaceIconTile = ReturnType<typeof workspaceIconTileFor>

export const OWN_WORKSPACE_ICON_TILES: readonly WorkspaceIconTile[] = [64, 256]

export const OTHER_WORKSPACE_ICON_TILES: readonly WorkspaceIconTile[] = [workspaceIconTileFor(20)]

export function workspaceIconUrls(
  workspaces: ReadonlyArray<{ workspaceId: string; iconKey: string | null | undefined }>,
  tiles: readonly WorkspaceIconTile[]
): string[] {
  return workspaces.flatMap(({ workspaceId, iconKey }) =>
    tiles.map((tile) => getWorkspaceIconUrl(workspaceId, iconKey, tile)).filter((url): url is string => !!url)
  )
}
