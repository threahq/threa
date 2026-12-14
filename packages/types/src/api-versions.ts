export const API_VERSIONS = [
  "2026-07-12",
  "2026-07-22",
  "2026-07-24",
  "2026-08-21",
  "2026-10-01",
  "2026-10-04",
  "2026-10-29",
  "2026-12-06",
  "2026-12-14",
] as const
export type ApiVersion = (typeof API_VERSIONS)[number]
export const CURRENT_API_VERSION: ApiVersion = API_VERSIONS[API_VERSIONS.length - 1]
