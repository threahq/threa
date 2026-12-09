export const PREVIEW_MAX_CHARS = 24_000

const TRUNCATION_MARKER = "\n…[preview truncated]"

export function buildPreview(lines: string[], maxLines: number): string {
  const preview = lines.slice(0, maxLines).join("\n")
  if (preview.length <= PREVIEW_MAX_CHARS) return preview
  return preview.slice(0, PREVIEW_MAX_CHARS) + TRUNCATION_MARKER
}
