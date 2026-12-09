import type { BotOutputManifest, BotRuntimeManifest } from "@threahq/types"
import { HttpError } from "@threahq/backend-common"

export function assertManifestAllows(manifest: BotRuntimeManifest | null, output: keyof BotOutputManifest): void {
  if (!manifest) return
  if (!manifest.output[output]) {
    throw new HttpError(`Bot runtime did not declare the "${output}" output capability`, {
      status: 400,
      code: "CAPABILITY_NOT_DECLARED",
    })
  }
}
