export interface WordProcessingServiceLike {
  processWord(workspaceId: string, attachmentId: string): Promise<void>
}
