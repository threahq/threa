export interface TextProcessingServiceLike {
  processText(workspaceId: string, attachmentId: string): Promise<void>
}
