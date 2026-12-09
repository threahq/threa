export interface ImageThumbnailServiceLike {
  generateThumbnail(workspaceId: string, attachmentId: string): Promise<void>
}
