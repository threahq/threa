import {
  TurnDeliveries,
  declaredUnsupported,
  type DispatchedTurnDriver,
  type DispatchedTurnRequest,
  type TurnDelivery,
  type TurnDispatchBinding,
  type TurnDispatchReceipt,
  type TurnSinkResolution,
} from "@threahq/agent-runtime"
import type { BotRuntimeService } from "./service"

export class ExternalTurnDriver implements DispatchedTurnDriver {
  readonly delivery: TurnDelivery = TurnDeliveries.EXTERNAL

  readonly sinkResolution: TurnSinkResolution = {
    commitMessage: { realizedBy: "completeBotInvocation (POST .../bot-invocations/{invocationId}/complete)" },
    observers: { realizedBy: "recordBotInvocationStep (POST .../bot-invocations/{invocationId}/steps)" },
    shouldAbort: declaredUnsupported("cancellation toward an external runner has no carrier yet"),
    toolSignalProvider: declaredUnsupported("the harness drives its own tools"),
    runAbortSignal: declaredUnsupported("the harness runs its own loop; there is no in-process LLM call to cancel"),
    newMessages: declaredUnsupported("third-party harnesses don't receive mid-turn messages"),
  }

  constructor(private readonly deps: { service: BotRuntimeService }) {}

  async dispatchTurn(request: DispatchedTurnRequest, binding: TurnDispatchBinding): Promise<TurnDispatchReceipt> {
    if (request.delivery !== this.delivery) {
      throw new Error(`ExternalTurnDriver serves "${this.delivery}" turns; got "${request.delivery}"`)
    }
    if (binding.contextHandle) {
      throw new Error("external context is hydrated at claim time; a pre-resolved context handle has no carrier")
    }
    const { invocation, wasNewlyInserted } = await this.deps.service.createInvocation({
      workspaceId: binding.workspaceId,
      rootStreamId: binding.rootStreamId,
      activeStreamId: binding.activeStreamId,
      sourceMessageId: binding.sourceMessageId,
      responseStreamId: binding.responseStreamId,
      actorId: binding.actorId,
      trigger: binding.trigger,
      requiredCapability: binding.requiredCapability,
      promptMarkdown: extractPromptMarkdown(request),
      authorUserId: binding.authorUserId,
      mentionedActorSlugs: binding.mentionedActorSlugs,
      targetInstanceId: binding.targetInstanceId,
      targetRuntimeSessionId: binding.targetRuntimeSessionId,
      metadata: binding.metadata,
    })
    return { invocationId: invocation.id, status: wasNewlyInserted ? "dispatched" : "deduplicated" }
  }
}

function extractPromptMarkdown(request: DispatchedTurnRequest): string {
  const [prompt, ...rest] = request.messages
  if (!prompt || rest.length > 0 || prompt.role !== "user" || typeof prompt.content !== "string") {
    throw new Error("external dispatch carries a single plain-text user prompt; history rides the claim payload")
  }
  return prompt.content
}
