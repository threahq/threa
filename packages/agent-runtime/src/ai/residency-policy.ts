export interface AIResidencyPolicy {
  isPinned(workspaceId: string): Promise<boolean>
}
