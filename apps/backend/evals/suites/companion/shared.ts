import type { AgentStepType } from "@threahq/types"
import type { EvalContext } from "../../framework/types"
import { COMPANION_TEMPERATURE } from "../../../src/features/agents"
import type { StorageProvider } from "../../../src/lib/storage/s3-client"
import type { CompanionOutput, CompanionTrajectoryStep } from "./types"

export function getModelConfig(ctx: EvalContext): { model: string; temperature: number } {
  const override = ctx.componentOverrides?.["companion"]
  return {
    model: override?.model ?? ctx.permutation.model,
    temperature: override?.temperature ?? ctx.permutation.temperature ?? COMPANION_TEMPERATURE,
  }
}

export function assertWebSearchEngines(ctx: EvalContext): void {
  if (ctx.credentials.webSearchEngines.length === 0) {
    throw new Error(
      "Companion evals need a web search engine with its key (EXA_API_KEY and/or SERPER_API_KEY) for full web_search tool access"
    )
  }
}

export const stubStorage: StorageProvider = {
  getObjectSize: async () => 0,
  objectExists: async () => false,
  getObjectStat: async () => ({ sizeBytes: 0, etag: "stub-etag" }),
  getSignedDownloadUrl: async () => "",
  getObject: async () => Buffer.alloc(0),
  getObjectRange: async () => Buffer.alloc(0),
  getObjectStream: async () => {
    throw new Error("Not implemented in stub")
  },
  getObjectContent: async () => {
    throw new Error("Not implemented in stub")
  },
  putObject: async () => {},
  putObjectFile: async () => {},
  delete: async () => {},
  copyObject: async () => {},
  createMultipartUpload: async () => {
    throw new Error("Not implemented in stub")
  },
  getSignedUploadPartUrl: async () => {
    throw new Error("Not implemented in stub")
  },
  listUploadedParts: async () => {
    throw new Error("Not implemented in stub")
  },
  completeMultipartUpload: async () => {
    throw new Error("Not implemented in stub")
  },
  abortMultipartUpload: async () => {
    throw new Error("Not implemented in stub")
  },
  putObjectStream: async () => {
    throw new Error("Not implemented in stub")
  },
}

export interface CompanionStepRecord {
  stepType: AgentStepType
  content: unknown
  sources: ReadonlyArray<{ url?: unknown; memoId?: string; streamId?: string; messageId?: string }> | null
  startedAt: Date
  completedAt: Date | null
}

export function toTrajectoryStep(step: CompanionStepRecord): CompanionTrajectoryStep {
  return {
    stepType: step.stepType,
    completed: step.completedAt !== null,
    sourceUrls: (step.sources ?? []).flatMap((source) => (typeof source.url === "string" ? [source.url] : [])),
    sourceMemoIds: (step.sources ?? []).flatMap((source) => (source.memoId ? [source.memoId] : [])),
    sourceStreamIds: (step.sources ?? []).flatMap((source) => (source.streamId ? [source.streamId] : [])),
    sourceMessageIds: (step.sources ?? []).flatMap((source) => (source.messageId ? [source.messageId] : [])),
    durationMs: step.completedAt ? step.completedAt.getTime() - step.startedAt.getTime() : null,
    ...(step.stepType === "tool_error" ||
    step.stepType === "tool_call" ||
    step.stepType === "workspace_search" ||
    step.stepType === "visit_page"
      ? { content: typeof step.content === "string" ? Array.from(step.content).slice(0, 4000).join("") : null }
      : {}),
  }
}

export function toWebSearchCalls(steps: CompanionStepRecord[]): NonNullable<CompanionOutput["toolCalls"]> {
  return steps
    .filter((step) => step.stepType === "web_search" && step.completedAt !== null)
    .map((step) => ({
      name: "web_search",
      args: { query: typeof step.content === "string" ? step.content : undefined },
    }))
}
