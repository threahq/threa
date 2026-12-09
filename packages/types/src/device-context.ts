import { z } from "zod"

const DEVICE_LAYOUTS = ["mobile", "desktop"] as const

const DEVICE_OSES = ["ios", "android", "macos", "windows", "linux", "chromeos", "other"] as const
export type DeviceOs = (typeof DEVICE_OSES)[number]

export const MAX_OPEN_DOC_IDS = 8

const deviceContextSchema = z.strictObject({
  layout: z.enum(DEVICE_LAYOUTS),
  os: z.enum(DEVICE_OSES),
  installed: z.boolean(),
  openDocIds: z
    .array(z.string().max(64))
    .max(MAX_OPEN_DOC_IDS)
    .default(() => []),
})

export type DeviceContext = z.output<typeof deviceContextSchema>

export function parseDeviceContext(value: unknown): DeviceContext | null {
  const parsed = deviceContextSchema.safeParse(value)
  return parsed.success ? parsed.data : null
}
