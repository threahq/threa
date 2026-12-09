export function derivedStoragePath(workspaceId: string, attachmentId: string, name: string): string {
  return `${workspaceId}/derived/${attachmentId}/${name}`
}
