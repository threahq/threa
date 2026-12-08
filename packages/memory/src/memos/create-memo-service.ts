import type { AI, DecisionsAvailability, ConfigResolver } from "@threahq/agent-runtime"
import type { AnalyticsReporter } from "@threahq/backend-common"
import type { Pool } from "pg"
import type { MemoryHost } from "../host"
import type { MessageFormatter } from "../message-formatter"
import { MemoClassifier } from "./classifier"
import { DecisionsMemoClassifier } from "./decisions-classifier"
import type { EmbeddingServiceLike } from "./embedding-service"
import { Memorizer } from "./memorizer"
import { ResidencyRoutedMemoClassifier } from "./residency-routed-classifier"
import { MemoService } from "./service"

export function createMemoService(deps: {
  pool: Pool
  ai: AI
  configResolver: ConfigResolver
  messageFormatter: MessageFormatter
  host: MemoryHost
  decisionsAvailability: DecisionsAvailability
  embeddingService: EmbeddingServiceLike
  analyticsReporter: AnalyticsReporter
  /** The decision model unpinned workspaces classify with; null when the deployment runs none, so all take inference. */
  decisionsModel?: string | null
  now?: () => Date
}): MemoService {
  const inference = new MemoClassifier(deps.ai, deps.configResolver, deps.messageFormatter)
  return new MemoService({
    pool: deps.pool,
    analyticsReporter: deps.analyticsReporter,
    classifier:
      deps.decisionsModel === null
        ? inference
        : new ResidencyRoutedMemoClassifier({
            residency: deps.host.residency,
            decisions: new DecisionsMemoClassifier(deps.ai, deps.decisionsModel),
            inference,
            availability: deps.decisionsAvailability,
          }),
    memorizer: new Memorizer(deps.ai, deps.configResolver, deps.messageFormatter),
    embeddingService: deps.embeddingService,
    messageFormatter: deps.messageFormatter,
    host: deps.host,
    now: deps.now,
  })
}
