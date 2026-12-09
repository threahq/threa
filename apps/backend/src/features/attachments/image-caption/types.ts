export interface ImageCaptionServiceLike {
  processImage(workspaceId: string, attachmentId: string): Promise<void>
}
