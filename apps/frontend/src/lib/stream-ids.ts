export const NON_SERVER_STREAM_ID_PREFIXES = [
  "draft_",
  "draft:",
  "conv:",
  "convs:",
  "compose:",
  "aside:",
  "context:",
  "test:",
  "page:",
] as const

export function isServerStreamId(streamId: string): boolean {
  return !NON_SERVER_STREAM_ID_PREFIXES.some((prefix) => streamId.startsWith(prefix))
}

export function isPagePane(panelId: string): boolean {
  return panelId.startsWith("page:")
}
