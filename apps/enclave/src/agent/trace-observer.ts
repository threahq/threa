import {
  buildMessageAad,
  bytesToBase64,
  sealMessage,
  serializeSealedPayload,
  type SealedSourceItem,
} from "@threahq/crypto"
import {
  AgentStepTypes,
  type AgentStepType,
  type SealedStep,
  type SealedStepStart,
  type EnclaveSealedSubstep,
  type TraceSource,
} from "@threahq/types"
import {
  TraceProjector,
  type AgentEvent,
  type AgentObserver,
  type TraceStepFinalize,
  type TraceStepRecord,
  type TraceStepSink,
  type TraceSubstepEntry,
} from "@threahq/agent-runtime/runtime"
import { mintStepId } from "../ids"

export interface EnclaveTraceObserverDeps {
  streamId: string
  replySsk: Uint8Array
  replyKeyGeneration: number
  senderId: string
  sendStepStarted: (step: SealedStepStart) => Promise<void>
  sendStep: (step: SealedStep) => Promise<void>
  sendSubstep: (substep: EnclaveSealedSubstep) => Promise<void>
}

interface EnclaveOpenStep {
  stepId: string
}

class EnclaveSealingSink implements TraceStepSink<EnclaveOpenStep> {
  constructor(private readonly deps: EnclaveTraceObserverDeps) {}

  async record(step: TraceStepRecord): Promise<void> {
    const stepId = mintStepId()
    const sealed = await this.seal(
      serializeSealedPayload(step.content, { sources: toSealedSources(step.sources) }),
      stepId
    )
    await this.openStep({ stepId, stepType: step.stepType, ...sealed })
    await this.deps.sendStep({
      stepId,
      stepType: step.stepType,
      ...sealed,
      ...(step.messageId !== undefined ? { messageId: step.messageId } : {}),
      ...(step.durationMs !== undefined ? { durationMs: step.durationMs } : {}),
    })
  }

  async open(params: { stepType: AgentStepType }): Promise<EnclaveOpenStep> {
    const stepId = mintStepId()
    await this.openStep({ stepId, stepType: params.stepType })
    return { stepId }
  }

  async complete(step: EnclaveOpenStep, final: TraceStepFinalize): Promise<void> {
    const sealed = await this.seal(
      serializeSealedPayload(final.content, { sources: toSealedSources(final.sources) }),
      step.stepId
    )
    await this.deps.sendStep({
      stepId: step.stepId,
      stepType: final.stepType,
      ...sealed,
      ...(final.messageId !== undefined ? { messageId: final.messageId } : {}),
      ...(final.durationMs !== undefined ? { durationMs: final.durationMs } : {}),
    })
  }

  async verify(): Promise<void> {
    throw new Error("EnclaveSealingSink cannot record a guardian verdict; guarded tools must not run on this surface")
  }

  async effects(): Promise<void> {
    throw new Error("EnclaveSealingSink cannot record tool effects; mutating tools must not run on this surface")
  }
  async substep(params: {
    stepType: AgentStepType
    step: EnclaveOpenStep
    text: string
    snapshot: TraceSubstepEntry[]
  }): Promise<void> {
    const sealed = await this.seal(params.text, params.step.stepId)
    const snapshot = await this.seal(JSON.stringify({ substeps: params.snapshot }), params.step.stepId)
    await this.deps.sendSubstep({
      stepType: params.stepType,
      ...sealed,
      stepId: params.step.stepId,
      snapshotCiphertext: snapshot.ciphertext,
      snapshotEnvelope: snapshot.envelope,
    })
  }

  private async openStep(step: SealedStepStart): Promise<void> {
    try {
      await this.deps.sendStepStarted(step)
    } catch {}
  }

  private async seal(
    content: string,
    stepId: string
  ): Promise<{ ciphertext: string; envelope: SealedStep["envelope"] }> {
    const sealed = await sealMessage({
      key: this.deps.replySsk,
      keyGeneration: this.deps.replyKeyGeneration,
      payload: content,
      aad: buildMessageAad({ streamId: this.deps.streamId, messageId: stepId, senderId: this.deps.senderId }),
    })
    return { ciphertext: bytesToBase64(sealed.ciphertext), envelope: sealed.envelope }
  }
}

export class EnclaveTraceObserver implements AgentObserver {
  private readonly projector: TraceProjector<EnclaveOpenStep>

  constructor(deps: EnclaveTraceObserverDeps) {
    this.projector = new TraceProjector(new EnclaveSealingSink(deps))
  }

  async handle(event: AgentEvent): Promise<void> {
    await this.projector.handle(event)
  }

  async emitTurnDigest(content: string): Promise<void> {
    await this.projector.record({ stepType: AgentStepTypes.TURN_DIGEST, content })
  }
}

function toSealedSources(sources: TraceSource[] | undefined): SealedSourceItem[] | undefined {
  const sealable = (sources ?? [])
    .filter((s): s is TraceSource & { url: string } => typeof s.url === "string" && s.url.length > 0)
    .map((s) => ({ type: s.type, title: s.title, url: s.url, ...(s.snippet ? { snippet: s.snippet } : {}) }))
  return sealable.length > 0 ? sealable : undefined
}
