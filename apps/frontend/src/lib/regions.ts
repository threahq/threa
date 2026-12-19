const REGION_LABELS = {
  "eu-north-1": "Europe (Stockholm)",
  "us-east-1": "US East (Virginia)",
}

export type HostedRegion = keyof typeof REGION_LABELS
export const HOSTED_REGIONS = Object.keys(REGION_LABELS) as HostedRegion[]

export function isHostedRegion(value: unknown): value is HostedRegion {
  return typeof value === "string" && Object.hasOwn(REGION_LABELS, value)
}

export function formatRegion(regionId: string): string {
  if (isHostedRegion(regionId)) return REGION_LABELS[regionId]
  return regionId === "local" ? "Local" : regionId
}
