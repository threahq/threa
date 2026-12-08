import type { Request, Response } from "express"
import { z } from "zod"
import { HttpError, validateRequest } from "@threahq/backend-common"
import { PERF_MARK_NAMES, performanceCaptureSchema } from "@threahq/types"
import type { PerfDiagnosticsService } from "./service"

/**
 * Hard ceiling on one stored capture, above every schema-valid payload — a
 * backstop for schema drift, not a limit a legitimate client reaches.
 */
export const PERF_CAPTURE_MAX_BYTES = 512_000

const knownMarkNames: ReadonlySet<string> = new Set(PERF_MARK_NAMES)

function dropDeployWindowSamples(body: unknown): unknown {
  if (typeof body !== "object" || body === null) return body
  const { samples } = body as { samples?: unknown }
  if (!Array.isArray(samples)) return body
  return {
    ...body,
    samples: samples.filter((sample) => {
      const name = (sample as { name?: unknown })?.name
      return typeof name !== "string" || knownMarkNames.has(name)
    }),
  }
}

const deployWindowCaptureSchema = z.preprocess(dropDeployWindowSamples, performanceCaptureSchema)

interface Dependencies {
  perfDiagnosticsService: PerfDiagnosticsService
}

export function createPerfDiagnosticsHandlers({ perfDiagnosticsService }: Dependencies) {
  return {
    async create(req: Request, res: Response) {
      const capture = validateRequest(deployWindowCaptureSchema, req.body)

      const byteSize = Buffer.byteLength(JSON.stringify(capture), "utf8")
      if (byteSize > PERF_CAPTURE_MAX_BYTES) {
        throw new HttpError("Performance capture is too large", {
          status: 413,
          code: "PERF_CAPTURE_TOO_LARGE",
        })
      }

      const { id } = await perfDiagnosticsService.createCapture({
        workspaceId: req.workspaceId!,
        userId: req.user!.id,
        capture,
        byteSize,
      })

      res.status(201).json({ id })
    },
  }
}
