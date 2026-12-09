export interface ExcelProcessingServiceLike {
  processExcel(workspaceId: string, attachmentId: string): Promise<void>
}
