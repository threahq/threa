import { getWorkspaceIconUrl, workspaceIconTileFor } from "@threahq/types"

type WorkspaceIconTile = ReturnType<typeof workspaceIconTileFor>

/** Every tile of a workspace's own icon: the sidebar and settings label draw 64, the settings row 256. */
export const OWN_WORKSPACE_ICON_TILES: readonly WorkspaceIconTile[] = [64, 256]

/** Another workspace's icon is drawn at 20 px at most (a Connect tab row). */
export const OTHER_WORKSPACE_ICON_TILES: readonly WorkspaceIconTile[] = [workspaceIconTileFor(20)]

/** The URLs `WorkspaceIcon` loads for these workspaces at these tiles; workspaces without an icon load none. */
export function workspaceIconUrls(
  workspaces: ReadonlyArray<{ workspaceId: string; iconKey: string | null | undefined }>,
  tiles: readonly WorkspaceIconTile[]
): string[] {
  return workspaces.flatMap(({ workspaceId, iconKey }) =>
    tiles.map((tile) => getWorkspaceIconUrl(workspaceId, iconKey, tile)).filter((url): url is string => !!url)
  )
}
