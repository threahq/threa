import type { Pool } from "pg"
import { generateSlug } from "@threahq/backend-common"
import {
  AttachmentSafetyStatuses,
  personaConfigPatchSchema,
  personaCustomConfigSchema,
  SYSTEM_PERSONA_EDITABLE_FIELDS,
  type SystemPersonaEditableField,
  AuthorTypes,
  CompanionModes,
  MemoryModes,
  StreamPurposes,
  PERSONA_ATTACHMENT_MAX_COUNT,
  PERSONA_ATTACHMENT_MAX_SIZE_BYTES,
  PERSONA_ATTACHMENT_ALLOWED_MIME_TYPES,
  isPersonaAttachmentMimeAllowed,
  type PersonaAttachmentItem,
  type PersonaAttachmentProcessingStatus,
  type PersonaConfigPatch,
  type PersonaConfigResponse,
  type PersonaConfigRevision,
  type PersonaCustomConfig,
  type PersonaDraftState,
  type PersonaListItem,
  type PersonaResolvedConfig,
  type ModelCatalogEntry,
} from "@threahq/types"
import { withTransaction } from "../../db"
import { HttpError } from "../../lib/errors"
import { logger } from "../../lib/logger"
import { OutboxRepository } from "../../lib/outbox"
import { attachmentId as generateAttachmentId } from "../../lib/id"
import {
  isAttachmentReadableViaShareOrReference,
  unboundAttachmentBlockedForCaller,
  type Attachment,
  type AttachmentService,
} from "../attachments"
import {
  personaAttachmentExtractionFailed,
  PersonaAttachmentRepository,
  type PersonaAttachmentListItem,
} from "./persona-attachment-repository"
import { planPersonaKnowledge, type PersonaKnowledgePlan } from "./companion/prompt/persona-knowledge-plan"
import type { StreamService } from "../streams"
import { AgentConfigOverrideRepository, type AgentConfigOverrideDetail } from "./agent-config-override-repository"
import { PersonaConfigDraftRepository } from "./persona-config-draft-repository"
import { PersonaConfigRevisionRepository } from "./persona-config-revision-repository"
import { PersonaRepository, type EditablePersona, type Persona } from "./persona-repository"
import { loadModelOffer } from "./turn-model"
import { loadModelCatalog, type ModelCatalogDeps } from "./model-catalog"
import { COMPANION_MODEL_ID, resolvePersonaStyleSlots } from "./companion/config"
import {
  applyBuiltInAgentPatch,
  builtInAgentConfigPatchSchema,
  getVisibleBuiltInAgentConfig,
  listVisibleBuiltInAgentConfigs,
  type BuiltInAgentConfig,
} from "./built-in-agents"

interface Dependencies extends ModelCatalogDeps {
  pool: Pool
  streamService: StreamService
  attachmentService: AttachmentService
  loadGovernedModels: (workspaceId: string) => Promise<string[]>
}

export interface PersonaCaller {
  userId: string
  isAdmin: boolean
}

const REVISION_LIST_LIMIT = 50

export type SetPersonaOverrideResult =
  | { outcome: "written"; persona: PersonaListItem; updatedAt: string | null }
  | { outcome: "conflict"; current: AgentConfigOverrideDetail | null }

export type UpdateCustomPersonaResult =
  | { outcome: "written"; persona: PersonaListItem; updatedAt: string }
  | { outcome: "conflict"; current: { config: PersonaResolvedConfig; updatedAt: string } | null }

const MAX_FORK_SLUG_ATTEMPTS = 50

function isUniqueViolation(error: unknown): boolean {
  return (error as { code?: string } | null)?.code === "23505"
}

function personaNotFound(): HttpError {
  return new HttpError("Persona not found", { status: 404, code: "PERSONA_NOT_FOUND" })
}

function forbidden(): HttpError {
  return new HttpError("Insufficient permissions", { status: 403, code: "FORBIDDEN" })
}

function customsOnly(): HttpError {
  return new HttpError("This action is only available for custom personas", {
    status: 400,
    code: "PERSONA_NOT_CUSTOM",
  })
}

function personaAttachmentLimitReached(): HttpError {
  return new HttpError(`A persona can have at most ${PERSONA_ATTACHMENT_MAX_COUNT} context attachments`, {
    status: 400,
    code: "PERSONA_ATTACHMENT_LIMIT",
  })
}

function personaAttachmentNotFound(): HttpError {
  return new HttpError("Persona attachment not found", { status: 404, code: "PERSONA_ATTACHMENT_NOT_FOUND" })
}

function personaAttachmentSourceNotFound(): HttpError {
  return new HttpError("Source attachment not found", {
    status: 404,
    code: "PERSONA_ATTACHMENT_SOURCE_NOT_FOUND",
  })
}

function personaAttachmentProcessingStatus(item: PersonaAttachmentListItem): PersonaAttachmentProcessingStatus {
  if (item.hasExtraction) return "ready"
  if (personaAttachmentExtractionFailed(item)) return "failed"
  return "processing"
}

function toPersonaAttachmentItem(item: PersonaAttachmentListItem, plan: PersonaKnowledgePlan): PersonaAttachmentItem {
  const processingStatus = personaAttachmentProcessingStatus(item)
  return {
    id: item.attachmentId,
    filename: item.filename,
    mimeType: item.mimeType,
    sizeBytes: item.sizeBytes,
    processingStatus,
    contextMode: processingStatus === "ready" ? plan.mode : null,
    position: item.position,
    createdAt: item.createdAt.toISOString(),
  }
}

function customRowToResolvedConfig(row: Persona): PersonaResolvedConfig {
  return {
    id: row.id,
    workspaceId: row.workspaceId,
    slug: row.slug,
    name: row.name,
    description: row.description,
    avatarEmoji: row.avatarEmoji,
    avatarUrl: row.avatarUrl,
    systemPrompt: row.systemPrompt ?? "",
    model: row.model,
    escalationModel: row.escalationModel,
    temperature: row.temperature,
    maxTokens: row.maxTokens,
    enabledTools: (row.enabledTools ?? []) as PersonaResolvedConfig["enabledTools"],
    tonePreset: null,
    brevityPreset: null,
    tonePrompt: row.tonePrompt,
    brevityPrompt: row.brevityPrompt,
    managedBy: row.managedBy,
    status: row.status,
    visibility: "visible",
    e2eCapable: false,
  }
}

function customRowToConfig(row: Persona): PersonaCustomConfig {
  return {
    name: row.name,
    description: row.description,
    avatarEmoji: row.avatarEmoji,
    systemPrompt: row.systemPrompt ?? "",
    model: row.model,
    escalationModel: row.escalationModel,
    temperature: row.temperature,
    maxTokens: row.maxTokens,
    enabledTools: (row.enabledTools ?? []) as PersonaCustomConfig["enabledTools"],
    tonePrompt: row.tonePrompt,
    brevityPrompt: row.brevityPrompt,
  }
}

function blankPersonaConfig(name: string): PersonaCustomConfig {
  return {
    name,
    description: null,
    avatarEmoji: null,
    systemPrompt: `You are ${name}.`,
    model: COMPANION_MODEL_ID,
    escalationModel: null,
    temperature: null,
    maxTokens: null,
    enabledTools: [],
    tonePrompt: null,
    brevityPrompt: null,
  }
}

function customRowToListItem(row: Persona): PersonaListItem {
  return {
    id: row.id,
    slug: row.slug,
    name: row.name,
    description: row.description,
    avatarEmoji: row.avatarEmoji,
    model: row.model,
    kind: row.managedBy === "user" ? "personal" : "custom",
    ownerUserId: row.ownerUserId,
    avatarUrl: row.avatarUrl,
    isCustomized: false,
    status: row.status,
  }
}

function assertSystemPersonaFieldsEditable(patch: PersonaConfigPatch): void {
  const editable = new Set<string>(SYSTEM_PERSONA_EDITABLE_FIELDS as readonly SystemPersonaEditableField[])
  const locked = Object.keys(patch).filter((key) => !editable.has(key))
  if (locked.length > 0) {
    throw new HttpError(`These fields are not editable for a system persona: ${locked.join(", ")}`, {
      status: 400,
      code: "PERSONA_FIELD_LOCKED",
    })
  }
}

function ungovernedEscalation(model: string): HttpError {
  return new HttpError(`Escalation model "${model}" is not in this workspace's delegation model set`, {
    status: 400,
    code: "UNSUPPORTED_PERSONA_MODEL",
  })
}

function toPersonaListItem(config: PersonaResolvedConfig, isCustomized: boolean): PersonaListItem {
  return {
    id: config.id,
    slug: config.slug,
    name: config.name,
    description: config.description,
    avatarEmoji: config.avatarEmoji,
    model: config.model,
    kind: "builtin",
    ownerUserId: null,
    avatarUrl: null,
    isCustomized,
    status: "active",
  }
}

export class PersonaConfigService {
  constructor(private deps: Dependencies) {}

  private get pool(): Pool {
    return this.deps.pool
  }

  private get streamService(): StreamService {
    return this.deps.streamService
  }

  private get attachmentService(): AttachmentService {
    return this.deps.attachmentService
  }

  private withModelIds<T extends { model?: string; escalationModel?: string | null }>(config: T): T {
    const modelIdOf = (ref: string) => this.deps.modelRegistry.modelIdOf(ref) ?? ref
    return {
      ...config,
      ...(config.model !== undefined ? { model: modelIdOf(config.model) } : {}),
      ...(config.escalationModel ? { escalationModel: modelIdOf(config.escalationModel) } : {}),
    }
  }

  async listModelCatalog(workspaceId: string): Promise<ModelCatalogEntry[]> {
    return loadModelCatalog(this.deps, workspaceId)
  }

  private isModelAssignable(model: string, base: BuiltInAgentConfig, isOffered: (model: string) => boolean): boolean {
    if (model === base.model || model === base.escalationModel) return true
    return isOffered(model)
  }

  private async assertModelsAllowed(
    workspaceId: string,
    agentId: string,
    patch: PersonaConfigPatch,
    base: BuiltInAgentConfig
  ): Promise<void> {
    const isOffered = await loadModelOffer(this.deps, workspaceId)
    if (
      patch.model !== undefined &&
      !this.isModelAssignable(patch.model, base, isOffered) &&
      patch.model !== (await this.resolveCurrentBuiltIn(workspaceId, agentId, base)).model
    ) {
      throw new HttpError(`Model "${patch.model}" is not an assignable persona model`, {
        status: 400,
        code: "UNSUPPORTED_PERSONA_MODEL",
      })
    }
    const escalation = patch.escalationModel
    if (escalation == null || escalation === base.escalationModel) return
    if (
      !this.isModelAssignable(escalation, base, isOffered) &&
      escalation !== (await this.resolveCurrentBuiltIn(workspaceId, agentId, base)).escalationModel
    ) {
      throw new HttpError(`Escalation model "${escalation}" is not an assignable persona model`, {
        status: 400,
        code: "UNSUPPORTED_PERSONA_MODEL",
      })
    }
    const governed = await this.deps.loadGovernedModels(workspaceId)
    if (governed.includes(escalation)) return
    if (escalation === (await this.resolveCurrentBuiltIn(workspaceId, agentId, base)).escalationModel) return
    throw ungovernedEscalation(escalation)
  }

  private async resolveCurrentBuiltIn(
    workspaceId: string,
    agentId: string,
    base: BuiltInAgentConfig
  ): Promise<BuiltInAgentConfig> {
    const detail = await AgentConfigOverrideRepository.findActiveDetailByWorkspaceAndAgent(
      this.pool,
      workspaceId,
      agentId
    )
    return detail ? applyBuiltInAgentPatch(base, detail.patch, { workspaceId, agentId }) : base
  }

  private isCustomModelLegal(model: string, current: Persona, isOffered: (model: string) => boolean): boolean {
    return model === current.model || model === current.escalationModel || isOffered(model)
  }

  private async assertCustomModelsAllowed(
    workspaceId: string,
    config: PersonaCustomConfig,
    current: Persona
  ): Promise<void> {
    const isOffered = await loadModelOffer(this.deps, workspaceId)
    if (!this.isCustomModelLegal(config.model, current, isOffered)) {
      throw new HttpError(`Model "${config.model}" is not an assignable persona model`, {
        status: 400,
        code: "UNSUPPORTED_PERSONA_MODEL",
      })
    }
    await this.assertCustomEscalationAllowed(workspaceId, config.escalationModel, current, isOffered)
  }

  private async assertCustomEscalationAllowed(
    workspaceId: string,
    escalation: string | null | undefined,
    current: Persona,
    isOffered: (model: string) => boolean
  ): Promise<void> {
    if (escalation == null) return
    if (!this.isCustomModelLegal(escalation, current, isOffered)) {
      throw new HttpError(`Escalation model "${escalation}" is not an assignable persona model`, {
        status: 400,
        code: "UNSUPPORTED_PERSONA_MODEL",
      })
    }
    if (escalation === current.escalationModel) return
    const governed = await this.deps.loadGovernedModels(workspaceId)
    if (governed.includes(escalation)) return
    throw ungovernedEscalation(escalation)
  }

  private async assertCustomDraftAllowed(
    workspaceId: string,
    patch: PersonaConfigPatch,
    current: Persona
  ): Promise<void> {
    if (patch.tonePreset !== undefined || patch.brevityPreset !== undefined) {
      throw new HttpError("Style presets are not editable for a custom persona", {
        status: 400,
        code: "PERSONA_FIELD_LOCKED",
      })
    }
    const isOffered = await loadModelOffer(this.deps, workspaceId)
    if (patch.model !== undefined && !this.isCustomModelLegal(patch.model, current, isOffered)) {
      throw new HttpError(`Model "${patch.model}" is not an assignable persona model`, {
        status: 400,
        code: "UNSUPPORTED_PERSONA_MODEL",
      })
    }
    await this.assertCustomEscalationAllowed(workspaceId, patch.escalationModel, current, isOffered)
  }

  private async resolveActiveTestStreamId(workspaceId: string, testStreamId: string | null): Promise<string | null> {
    if (!testStreamId) return null
    const stream = await this.streamService.getStreamById(workspaceId, testStreamId)
    return stream && !stream.archivedAt ? stream.id : null
  }

  async listArchived(workspaceId: string, caller: PersonaCaller): Promise<PersonaListItem[]> {
    const rows = await PersonaRepository.listArchivedCustoms(this.pool, workspaceId, {
      includeWorkspace: caller.isAdmin,
      ownerUserId: caller.userId,
    })
    return rows.map((row) => customRowToListItem(row))
  }

  async listVisible(workspaceId: string): Promise<PersonaListItem[]> {
    const overrides = await AgentConfigOverrideRepository.listActiveByWorkspace(this.pool, workspaceId)
    const overridesByAgentId = new Map(overrides.map((override) => [override.agentId, override.patch]))
    const builtIns = listVisibleBuiltInAgentConfigs().map((base) => {
      const patch = overridesByAgentId.get(base.id)
      if (patch === undefined) return toPersonaListItem(base, false)
      try {
        const resolved = applyBuiltInAgentPatch(base, patch, { workspaceId, agentId: base.id })
        return toPersonaListItem(resolved, true)
      } catch (error) {
        logger.warn({ error, workspaceId, agentId: base.id }, "invalid persona override patch; listing code defaults")
        return toPersonaListItem(base, true)
      }
    })
    const customs = await PersonaRepository.listActiveCustoms(this.pool, workspaceId)
    return [...builtIns, ...customs.map(customRowToListItem)]
  }

  private async authorizeEditableOr404(
    workspaceId: string,
    personaId: string,
    caller: PersonaCaller
  ): Promise<EditablePersona> {
    const editable = await PersonaRepository.resolveEditable(this.pool, workspaceId, personaId, {
      userId: caller.userId,
    })
    if (!editable) throw personaNotFound()
    this.assertMayEdit(editable, caller)
    return editable
  }

  private assertMayEdit(editable: EditablePersona, caller: PersonaCaller): void {
    if (editable.kind === "custom" && editable.row.managedBy === "user") return
    if (!caller.isAdmin) throw forbidden()
  }

  async getConfig(
    workspaceId: string,
    personaId: string,
    caller: PersonaCaller
  ): Promise<PersonaConfigResponse | null> {
    const editable = await PersonaRepository.resolveEditable(this.pool, workspaceId, personaId, {
      userId: caller.userId,
    })
    if (!editable) return null
    this.assertMayEdit(editable, caller)

    const draft = await this.loadCallerDraft(workspaceId, personaId, caller.userId)

    if (editable.kind === "custom") {
      const { row } = editable
      const attachments = await this.listAttachments(workspaceId, personaId)
      return {
        kind: row.managedBy === "user" ? "personal" : "custom",
        defaults: null,
        overridePatch: null,
        overrideUpdatedAt: row.updatedAt.toISOString(),
        resolved: customRowToResolvedConfig(row),
        draft,
        availableModels: await this.listModelCatalog(workspaceId),
        attachments,
      }
    }

    const { base } = editable
    const detail = await AgentConfigOverrideRepository.findActiveDetailByWorkspaceAndAgent(
      this.pool,
      workspaceId,
      personaId
    )
    const resolved: BuiltInAgentConfig = detail
      ? applyBuiltInAgentPatch(base, detail.patch, { workspaceId, agentId: personaId })
      : base

    let overridePatch: PersonaConfigPatch | null = null
    if (detail) {
      const parsed = builtInAgentConfigPatchSchema.parse(detail.patch)
      delete parsed.status
      overridePatch = parsed
    }

    return {
      kind: "builtin",
      defaults: base,
      overridePatch,
      overrideUpdatedAt: detail?.updatedAt ?? null,
      resolved,
      draft,
      availableModels: await this.listModelCatalog(workspaceId),
      attachments: [],
    }
  }

  private async listAttachments(workspaceId: string, personaId: string): Promise<PersonaAttachmentItem[]> {
    const rows = await PersonaAttachmentRepository.listForPersona(this.pool, workspaceId, personaId)
    const plans = planPersonaKnowledge(
      rows.map((row) => ({
        fullTextChars: row.fullTextChars,
        summaryChars: row.summaryChars,
        extractionFailed: personaAttachmentExtractionFailed(row),
      }))
    )
    return rows.map((row, index) => toPersonaAttachmentItem(row, plans[index]!))
  }

  private async loadCallerDraft(
    workspaceId: string,
    personaId: string,
    callerId: string
  ): Promise<PersonaDraftState | null> {
    const draftDetail = await PersonaConfigDraftRepository.findByOwner(this.pool, workspaceId, personaId, callerId)
    if (!draftDetail) return null
    const parsed = personaConfigPatchSchema.parse(draftDetail.patch)
    const testStreamId = await this.resolveActiveTestStreamId(workspaceId, draftDetail.testStreamId)
    return { patch: parsed, testStreamId, updatedAt: draftDetail.updatedAt }
  }

  async setOverride(
    workspaceId: string,
    agentId: string,
    requested: PersonaConfigPatch,
    expectedUpdatedAt: string | null,
    callerId: string
  ): Promise<SetPersonaOverrideResult> {
    const patch = this.withModelIds(requested)
    const base = getVisibleBuiltInAgentConfig(agentId)
    if (!base) {
      throw new Error(`setOverride called for non-editable persona ${agentId}`)
    }
    assertSystemPersonaFieldsEditable(patch)
    await this.assertModelsAllowed(workspaceId, agentId, patch, base)

    const isReset = Object.keys(patch).length === 0

    const txnResult = await withTransaction(this.pool, async (client) => {
      if (isReset) {
        const result = await AgentConfigOverrideRepository.deleteActive(client, {
          workspaceId,
          agentId,
          expectedUpdatedAt,
        })
        if (result.outcome === "conflict") {
          return result
        }
        const deletedDraft = await PersonaConfigDraftRepository.deleteByOwner(client, workspaceId, agentId, callerId)
        const persona = toPersonaListItem(base, false)
        await OutboxRepository.insert(client, "agent_config:updated", { workspaceId, agentId, persona })
        return {
          outcome: "written" as const,
          persona,
          updatedAt: null,
          testStreamId: deletedDraft?.testStreamId ?? null,
        }
      }

      const result = await AgentConfigOverrideRepository.upsertActive(client, {
        workspaceId,
        agentId,
        patch,
        expectedUpdatedAt,
      })
      if (result.outcome === "conflict") {
        return result
      }

      const deletedDraft = await PersonaConfigDraftRepository.deleteByOwner(client, workspaceId, agentId, callerId)

      const resolved = applyBuiltInAgentPatch(base, patch, { workspaceId, agentId })
      const persona = toPersonaListItem(resolved, true)
      await OutboxRepository.insert(client, "agent_config:updated", { workspaceId, agentId, persona })
      await PersonaConfigRevisionRepository.insert(client, {
        workspaceId,
        agentId,
        patch,
        createdByKind: AuthorTypes.USER,
        createdById: callerId,
      })
      return {
        outcome: "written" as const,
        persona,
        updatedAt: result.updatedAt,
        testStreamId: deletedDraft?.testStreamId ?? null,
      }
    })

    if (txnResult.outcome === "written" && txnResult.testStreamId) {
      try {
        await this.streamService.archiveStream(txnResult.testStreamId, workspaceId, callerId)
      } catch (error) {
        logger.warn(
          { error, workspaceId, agentId, testStreamId: txnResult.testStreamId },
          "persona override saved but archiving the test stream failed"
        )
      }
    }

    if (txnResult.outcome === "written") {
      const { testStreamId: _testStreamId, ...written } = txnResult
      return written
    }
    return txnResult
  }

  async listRevisions(workspaceId: string, agentId: string, caller: PersonaCaller): Promise<PersonaConfigRevision[]> {
    await this.authorizeEditableOr404(workspaceId, agentId, caller)
    const records = await PersonaConfigRevisionRepository.listByWorkspaceAndAgent(
      this.pool,
      workspaceId,
      agentId,
      REVISION_LIST_LIMIT + 1
    )
    if (records.length > REVISION_LIST_LIMIT) {
      logger.warn(
        { workspaceId, agentId, limit: REVISION_LIST_LIMIT },
        "persona revision list hit cap; older revisions omitted"
      )
    }
    return records.slice(0, REVISION_LIST_LIMIT).map(({ agentId: _agentId, ...revision }) => revision)
  }

  async restoreRevision(
    workspaceId: string,
    personaId: string,
    revisionId: string,
    expectedUpdatedAt: string | null,
    caller: PersonaCaller
  ): Promise<SetPersonaOverrideResult | UpdateCustomPersonaResult> {
    const editable = await this.authorizeEditableOr404(workspaceId, personaId, caller)
    const revision = await PersonaConfigRevisionRepository.findById(this.pool, workspaceId, revisionId)
    if (!revision || revision.agentId !== personaId) {
      throw new HttpError("Persona revision not found", { status: 404, code: "PERSONA_REVISION_NOT_FOUND" })
    }

    const incompatible = (): HttpError =>
      new HttpError("This revision can no longer be restored — its configuration is out of date", {
        status: 422,
        code: "PERSONA_REVISION_INCOMPATIBLE",
      })

    const asIncompatible = (error: unknown): never => {
      if (
        error instanceof HttpError &&
        (error.code === "PERSONA_FIELD_LOCKED" || error.code === "UNSUPPORTED_PERSONA_MODEL")
      ) {
        throw new HttpError("This revision can no longer be restored — its configuration is no longer allowed", {
          status: 422,
          code: "PERSONA_REVISION_INCOMPATIBLE",
        })
      }
      throw error
    }

    if (editable.kind === "custom") {
      const parsed = personaCustomConfigSchema.safeParse(revision.patch)
      if (!parsed.success) throw incompatible()
      return this.updateCustom(workspaceId, personaId, parsed.data, expectedUpdatedAt, caller).catch(asIncompatible)
    }

    const parsed = personaConfigPatchSchema.safeParse(revision.patch)
    if (!parsed.success) throw incompatible()
    return this.setOverride(workspaceId, personaId, parsed.data, expectedUpdatedAt, caller.userId).catch(asIncompatible)
  }

  async saveDraft(
    workspaceId: string,
    agentId: string,
    caller: PersonaCaller,
    requested: PersonaConfigPatch
  ): Promise<PersonaDraftState> {
    const patch = this.withModelIds(requested)
    const editable = await this.authorizeEditableOr404(workspaceId, agentId, caller)
    if (editable.kind === "custom") {
      await this.assertCustomDraftAllowed(workspaceId, patch, editable.row)
    } else {
      assertSystemPersonaFieldsEditable(patch)
      await this.assertModelsAllowed(workspaceId, agentId, patch, editable.base)
    }

    const detail = await PersonaConfigDraftRepository.upsert(this.pool, {
      workspaceId,
      agentId,
      createdBy: caller.userId,
      patch,
    })
    return { patch, testStreamId: detail.testStreamId, updatedAt: detail.updatedAt }
  }

  async discardDraft(workspaceId: string, agentId: string, caller: PersonaCaller): Promise<void> {
    await this.authorizeEditableOr404(workspaceId, agentId, caller)
    const callerId = caller.userId
    const draft = await PersonaConfigDraftRepository.findByOwner(this.pool, workspaceId, agentId, callerId)
    if (!draft) return
    if (draft.testStreamId) {
      await this.streamService.archiveStream(draft.testStreamId, workspaceId, callerId)
    }
    await PersonaConfigDraftRepository.deleteByOwner(this.pool, workspaceId, agentId, callerId)
  }

  async ensureTestStream(workspaceId: string, agentId: string, caller: PersonaCaller): Promise<{ streamId: string }> {
    const editable = await this.authorizeEditableOr404(workspaceId, agentId, caller)
    const callerId = caller.userId
    const personaName = editable.kind === "custom" ? editable.row.name : editable.base.name

    const draft = await PersonaConfigDraftRepository.findByOwner(this.pool, workspaceId, agentId, callerId)
    const activeStreamId = await this.resolveActiveTestStreamId(workspaceId, draft?.testStreamId ?? null)
    if (activeStreamId) return { streamId: activeStreamId }

    const stream = await this.streamService.createScratchpad({
      workspaceId,
      displayName: `${personaName} draft test`,
      companionMode: CompanionModes.ON,
      companionPersonaId: agentId,
      memoryMode: MemoryModes.OFF,
      purpose: StreamPurposes.PERSONA_TEST,
      createdBy: callerId,
    })
    await PersonaConfigDraftRepository.bindTestStream(this.pool, {
      workspaceId,
      agentId,
      createdBy: callerId,
      testStreamId: stream.id,
    })
    return { streamId: stream.id }
  }

  async forkPersona(
    workspaceId: string,
    sourcePersonaId: string | null,
    name: string,
    scope: "workspace" | "personal",
    caller: PersonaCaller
  ): Promise<PersonaListItem> {
    if (scope === "workspace" && !caller.isAdmin) throw forbidden()

    const trimmedName = name.trim()
    if (trimmedName.length === 0) {
      throw new HttpError("Persona name is required", { status: 400, code: "VALIDATION_ERROR" })
    }

    const ownerUserId = scope === "personal" ? caller.userId : undefined
    const config = sourcePersonaId
      ? await this.forkConfigFromSource(workspaceId, sourcePersonaId, trimmedName, caller)
      : blankPersonaConfig(trimmedName)
    const baseSlug = generateSlug(trimmedName) || "persona"

    for (let attempt = 0; attempt < MAX_FORK_SLUG_ATTEMPTS; attempt++) {
      const slug = attempt === 0 ? baseSlug : `${baseSlug}-${attempt + 1}`
      try {
        return await withTransaction(this.pool, async (client) => {
          const row = await PersonaRepository.insertWorkspacePersona(client, {
            workspaceId,
            slug,
            config,
            ownerUserId,
          })
          await PersonaConfigRevisionRepository.insert(client, {
            workspaceId,
            agentId: row.id,
            patch: customRowToConfig(row),
            createdByKind: AuthorTypes.USER,
            createdById: caller.userId,
          })
          const persona = customRowToListItem(row)
          await OutboxRepository.insert(client, "agent_config:updated", { workspaceId, agentId: row.id, persona })
          return persona
        })
      } catch (error) {
        if (!isUniqueViolation(error)) throw error
      }
    }
    throw new HttpError("Could not generate a unique persona slug", { status: 409, code: "PERSONA_SLUG_CONFLICT" })
  }

  private async forkConfigFromSource(
    workspaceId: string,
    sourcePersonaId: string,
    name: string,
    caller: PersonaCaller
  ): Promise<PersonaCustomConfig> {
    const source = await PersonaRepository.findById(this.pool, workspaceId, sourcePersonaId)
    if (!source || (source.managedBy === "user" && source.ownerUserId !== caller.userId)) {
      throw new HttpError("Source persona not found", { status: 404, code: "PERSONA_SOURCE_NOT_FOUND" })
    }
    const slots = resolvePersonaStyleSlots(source)
    const governed = await this.deps.loadGovernedModels(workspaceId)
    const escalationModel =
      source.escalationModel && governed.includes(source.escalationModel) ? source.escalationModel : null
    return {
      name,
      description: source.description,
      avatarEmoji: source.avatarEmoji,
      systemPrompt: source.systemPrompt ?? "",
      model: source.model,
      escalationModel,
      temperature: source.temperature,
      maxTokens: source.maxTokens,
      enabledTools: (source.enabledTools ?? []) as PersonaCustomConfig["enabledTools"],
      tonePrompt: slots.tone ?? null,
      brevityPrompt: slots.brevity ?? null,
    }
  }

  async updateCustom(
    workspaceId: string,
    personaId: string,
    requested: PersonaCustomConfig,
    expectedUpdatedAt: string | null,
    caller: PersonaCaller
  ): Promise<UpdateCustomPersonaResult> {
    const config = this.withModelIds(requested)
    const callerId = caller.userId
    const editable = await this.authorizeEditableOr404(workspaceId, personaId, caller)
    if (editable.kind !== "custom") throw customsOnly()
    await this.assertCustomModelsAllowed(workspaceId, config, editable.row)

    const txnResult = await withTransaction(this.pool, async (client) => {
      const result = await PersonaRepository.updateWorkspacePersona(client, {
        workspaceId,
        personaId,
        expectedUpdatedAt,
        config,
        viewer: { userId: callerId },
      })
      if (result.outcome === "conflict") {
        const current = result.current
          ? { config: customRowToResolvedConfig(result.current), updatedAt: result.current.updatedAt.toISOString() }
          : null
        return { outcome: "conflict" as const, current }
      }

      const deletedDraft = await PersonaConfigDraftRepository.deleteByOwner(client, workspaceId, personaId, callerId)
      await PersonaConfigRevisionRepository.insert(client, {
        workspaceId,
        agentId: personaId,
        patch: config,
        createdByKind: AuthorTypes.USER,
        createdById: callerId,
      })
      const persona = customRowToListItem(result.row)
      await OutboxRepository.insert(client, "agent_config:updated", { workspaceId, agentId: personaId, persona })
      return {
        outcome: "written" as const,
        persona,
        updatedAt: result.updatedAt,
        testStreamId: deletedDraft?.testStreamId ?? null,
      }
    })

    if (txnResult.outcome === "written" && txnResult.testStreamId) {
      try {
        await this.streamService.archiveStream(txnResult.testStreamId, workspaceId, callerId)
      } catch (error) {
        logger.warn(
          { error, workspaceId, personaId, testStreamId: txnResult.testStreamId },
          "custom persona saved but archiving the test stream failed"
        )
      }
    }

    if (txnResult.outcome === "written") {
      const { testStreamId: _testStreamId, ...written } = txnResult
      return written
    }
    return txnResult
  }

  async setCustomStatus(
    workspaceId: string,
    personaId: string,
    status: "active" | "archived",
    caller: PersonaCaller
  ): Promise<PersonaListItem> {
    const editable = await this.authorizeEditableOr404(workspaceId, personaId, caller)
    if (editable.kind !== "custom") throw customsOnly()

    return withTransaction(this.pool, async (client) => {
      const row = await PersonaRepository.setStatus(client, {
        workspaceId,
        personaId,
        status,
        viewer: { userId: caller.userId },
      })
      if (!row) throw personaNotFound()
      const persona = customRowToListItem(row)
      await OutboxRepository.insert(client, "agent_config:updated", { workspaceId, agentId: personaId, persona })
      return persona
    })
  }

  async setCustomAvatar(
    workspaceId: string,
    personaId: string,
    avatarBasePath: string | null,
    caller: PersonaCaller
  ): Promise<{ persona: PersonaListItem; previousAvatarUrl: string | null; updatedAt: string }> {
    const editable = await this.authorizeEditableOr404(workspaceId, personaId, caller)
    if (editable.kind !== "custom") throw customsOnly()

    const previousAvatarUrl = editable.row.avatarUrl
    if (avatarBasePath === null && previousAvatarUrl === null) {
      return {
        persona: customRowToListItem(editable.row),
        previousAvatarUrl: null,
        updatedAt: editable.row.updatedAt.toISOString(),
      }
    }

    const { persona, updatedAt } = await withTransaction(this.pool, async (client) => {
      const row = await PersonaRepository.updateAvatarUrl(client, {
        workspaceId,
        personaId,
        avatarUrl: avatarBasePath,
        viewer: { userId: caller.userId },
      })
      if (!row) throw personaNotFound()
      const item = customRowToListItem(row)
      await OutboxRepository.insert(client, "agent_config:updated", { workspaceId, agentId: personaId, persona: item })
      return { persona: item, updatedAt: row.updatedAt.toISOString() }
    })
    return { persona, previousAvatarUrl, updatedAt }
  }

  async bindAttachment(
    workspaceId: string,
    personaId: string,
    caller: PersonaCaller,
    attachmentId: string
  ): Promise<PersonaAttachmentItem> {
    const editable = await this.authorizeEditableOr404(workspaceId, personaId, caller)
    if (editable.kind !== "custom") throw customsOnly()

    const attachment = await this.attachmentService.getById(workspaceId, attachmentId)
    if (!attachment || attachment.uploadedBy !== caller.userId) {
      throw personaAttachmentNotFound()
    }
    if (attachment.streamId || attachment.messageId) {
      throw new HttpError("This file is already attached to a message", {
        status: 400,
        code: "PERSONA_ATTACHMENT_BOUND",
      })
    }
    const blockReason = this.attachmentService.getSharingBlockReason(attachment)
    if (blockReason) {
      throw new HttpError(blockReason, { status: 400, code: "PERSONA_ATTACHMENT_NOT_SETTLED" })
    }
    this.assertPersonaMimeAndSizeEligible(attachment)

    let binding
    try {
      binding = await withTransaction(this.pool, async (client) =>
        PersonaAttachmentRepository.insertBinding(client, {
          attachmentId,
          workspaceId,
          personaId,
          createdBy: caller.userId,
          maxCount: PERSONA_ATTACHMENT_MAX_COUNT,
        })
      )
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new HttpError("This file is already attached to a persona", {
          status: 409,
          code: "PERSONA_ATTACHMENT_ALREADY_BOUND",
        })
      }
      throw error
    }
    if (!binding) {
      await this.attachmentService
        .deleteIfUnbound(workspaceId, attachmentId)
        .then((result) => {
          if (!result.deleted) {
            logger.info({ attachmentId }, "persona cap-race cleanup skipped — file was claimed by a message")
          }
        })
        .catch((err) => {
          logger.error({ err, attachmentId }, "failed to clean up persona attachment after cap race")
        })
      throw personaAttachmentLimitReached()
    }

    return {
      id: attachmentId,
      filename: attachment.filename,
      mimeType: attachment.mimeType,
      sizeBytes: attachment.sizeBytes,
      processingStatus: "processing",
      contextMode: null,
      position: binding.position,
      createdAt: binding.createdAt.toISOString(),
    }
  }

  private assertPersonaMimeAndSizeEligible(attachment: Pick<Attachment, "mimeType" | "sizeBytes">): void {
    if (!isPersonaAttachmentMimeAllowed(attachment.mimeType)) {
      throw new HttpError(
        `File type "${attachment.mimeType}" is not allowed. Allowed: text/*, ${PERSONA_ATTACHMENT_ALLOWED_MIME_TYPES.join(", ")}`,
        { status: 400, code: "PERSONA_ATTACHMENT_INVALID_TYPE" }
      )
    }
    if (attachment.sizeBytes > PERSONA_ATTACHMENT_MAX_SIZE_BYTES) {
      throw new HttpError(`File exceeds the ${PERSONA_ATTACHMENT_MAX_SIZE_BYTES}-byte limit`, {
        status: 400,
        code: "PERSONA_ATTACHMENT_TOO_LARGE",
      })
    }
  }

  private async assertCallerCanReadSource(source: Attachment, workspaceId: string, userId: string): Promise<void> {
    if (source.streamId) {
      const accessible = await this.streamService.tryAccess(source.streamId, workspaceId, userId)
      if (accessible) return
      const granted = await isAttachmentReadableViaShareOrReference(this.pool, source, workspaceId, userId)
      if (granted) return
      throw personaAttachmentSourceNotFound()
    }
    if (unboundAttachmentBlockedForCaller(source, userId)) throw personaAttachmentSourceNotFound()
  }

  async attachFromExisting(
    workspaceId: string,
    personaId: string,
    caller: PersonaCaller,
    sourceAttachmentId: string
  ): Promise<PersonaAttachmentItem> {
    const editable = await this.authorizeEditableOr404(workspaceId, personaId, caller)
    if (editable.kind !== "custom") throw customsOnly()

    const source = await this.attachmentService.getById(workspaceId, sourceAttachmentId)
    if (!source) throw personaAttachmentSourceNotFound()

    await this.assertCallerCanReadSource(source, workspaceId, caller.userId)

    if (source.safetyStatus !== AttachmentSafetyStatuses.CLEAN || source.e2eOnly) {
      throw new HttpError("This file cannot be attached as persona knowledge (not a scanned-clean file)", {
        status: 400,
        code: "PERSONA_ATTACHMENT_SOURCE_NOT_CLEAN",
      })
    }
    this.assertPersonaMimeAndSizeEligible(source)

    const newId = generateAttachmentId()
    const copy = await this.attachmentService.copyForPersona({
      source,
      newId,
      uploadedBy: caller.userId,
    })

    let binding
    try {
      binding = await withTransaction(this.pool, async (client) =>
        PersonaAttachmentRepository.insertBinding(client, {
          attachmentId: newId,
          workspaceId,
          personaId,
          createdBy: caller.userId,
          maxCount: PERSONA_ATTACHMENT_MAX_COUNT,
        })
      )
    } catch (error) {
      await this.attachmentService.deleteIfUnbound(workspaceId, newId).catch((err) => {
        logger.error({ err, attachmentId: newId }, "failed to clean up persona copy after bind error")
      })
      throw error
    }
    if (!binding) {
      await this.attachmentService.deleteIfUnbound(workspaceId, newId).catch((err) => {
        logger.error({ err, attachmentId: newId }, "failed to clean up persona copy after cap race")
      })
      throw personaAttachmentLimitReached()
    }

    const items = await this.listAttachments(workspaceId, personaId)
    const created = items.find((item) => item.id === newId)
    if (created) return created

    return {
      id: newId,
      filename: copy.filename,
      mimeType: copy.mimeType,
      sizeBytes: copy.sizeBytes,
      processingStatus: "processing",
      contextMode: null,
      position: binding.position,
      createdAt: binding.createdAt.toISOString(),
    }
  }

  async removeAttachment(
    workspaceId: string,
    personaId: string,
    attachmentId: string,
    caller: PersonaCaller
  ): Promise<void> {
    const editable = await this.authorizeEditableOr404(workspaceId, personaId, caller)
    if (editable.kind !== "custom") throw customsOnly()

    const deleted = await PersonaAttachmentRepository.deleteBinding(this.pool, workspaceId, personaId, attachmentId)
    if (!deleted) throw personaAttachmentNotFound()

    const result = await this.attachmentService.deleteIfUnbound(workspaceId, attachmentId)
    if (!result.deleted) {
      logger.info(
        { workspaceId, personaId, attachmentId },
        "persona attachment unbound but file left intact — claimed by a message"
      )
    }
  }
}
