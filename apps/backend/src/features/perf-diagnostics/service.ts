import type { Pool } from "pg"
import { HttpError } from "@threahq/backend-common"
import type { PerformanceCapture } from "@threahq/types"
import { perfCaptureId } from "../../lib/id"
import { PerformanceCaptureRepository } from "./repository"

export type GetPerfDiagnosticsOptIn = (workspaceId: string, userId: string) => Promise<boolean>

export interface CreatePerformanceCaptureInput {
  workspaceId: string
  userId: string
  capture: PerformanceCapture
  byteSize: number
}

export class PerfDiagnosticsService {
  constructor(
    private readonly pool: Pool,
    private readonly getOptIn: GetPerfDiagnosticsOptIn
  ) {}

  async createCapture(input: CreatePerformanceCaptureInput): Promise<{ id: string }> {
    if (!(await this.getOptIn(input.workspaceId, input.userId))) {
      throw new HttpError("Performance diagnostics are not enabled for this user", {
        status: 403,
        code: "PERF_DIAGNOSTICS_NOT_CONSENTED",
      })
    }

    const id = perfCaptureId()
    await PerformanceCaptureRepository.insert(this.pool, {
      id,
      workspaceId: input.workspaceId,
      userId: input.userId,
      captureId: input.capture.captureId,
      appVersion: input.capture.appVersion,
      deviceClass: input.capture.deviceClass,
      startedAt: input.capture.startedAt,
      sampleCount: input.capture.samples.length,
      byteSize: input.byteSize,
      samples: input.capture.samples,
    })

    return { id }
  }
}
