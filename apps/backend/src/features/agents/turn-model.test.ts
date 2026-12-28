import { describe, expect, it } from "bun:test"
import { createModelRegistry } from "@threahq/agent-runtime"
import {
  fallbackModelFor,
  resolveModelChain,
  resolveTurnModel,
  type ResolvedTurnModel,
  type TurnModelContext,
} from "./turn-model"
import type { TurnPurpose } from "./turn-purpose"

const SONNET = "anthropic/claude-sonnet-4.6"
const OPUS = "anthropic/claude-opus-4.8"
const TERRA = "openai/gpt-5.6-terra"

const SAVANT = "subq/subq-savant-1.4"
const HAIKU = "anthropic/claude-haiku-5.5"
const LUNA = "openai/gpt-6-luna"

const via = (model: string) => `openrouter:${model}`
const oneRoute = (model: string) => [via(model)]
type ChosenTurnModel = DistributiveOmit<ResolvedTurnModel, "route">
const routed = (chosen: ChosenTurnModel): ResolvedTurnModel => ({ ...chosen, route: via(chosen.model) })
type DistributiveOmit<T, K extends keyof T> = T extends unknown ? Omit<T, K> : never

const persona = { model: SONNET, escalationModel: OPUS }
const standardModels = {
  tierOf: () => "standard" as const,
  entitlements: { premiumModels: false, lockedModels: false },
}
const unpinned = {
  residencyPinned: false,
  isSingleRegion: () => false,
  routesFor: oneRoute,
  ...standardModels,
  providerFailedRoute: null,
}
const supersede: TurnPurpose = { kind: "supersede_rerun", supersedesSessionId: "agsess_prev" }

describe("resolveTurnModel", () => {
  const nonEscalatingPurposes: TurnPurpose[] = [
    { kind: "catch_up" },
    { kind: "mention" },
    { kind: "follow_up", followUpId: "agfu_01" },
  ]

  for (const purpose of nonEscalatingPurposes) {
    it(`${purpose.kind} always runs persona.model`, () => {
      expect(resolveTurnModel(persona, { purpose, supersededSession: null, ...unpinned })).toEqual(
        routed({ model: SONNET, escalated: false })
      )
    })
  }

  it("supersede rerun whose previous attempt failed validation escalates", () => {
    expect(
      resolveTurnModel(persona, {
        purpose: supersede,
        supersededSession: { responseValidationFailed: true },
        ...unpinned,
      })
    ).toEqual(routed({ model: OPUS, escalated: true, fromModel: SONNET, cause: "previous_attempt_failed_validation" }))
  })

  it("a turn inside a live subagent thread runs the run's delegated model", () => {
    expect(
      resolveTurnModel(persona, {
        purpose: { kind: "subagent_kickoff", subagentRunId: "subagent_01" },
        supersededSession: null,
        activeSubagentModel: TERRA,
        ...unpinned,
      })
    ).toEqual(routed({ model: TERRA, escalated: true, fromModel: SONNET, cause: "subagent" }))
  })

  it("the subagent binding wins over the supersede escalation", () => {
    expect(
      resolveTurnModel(persona, {
        purpose: supersede,
        supersededSession: { responseValidationFailed: true },
        activeSubagentModel: TERRA,
        ...unpinned,
      })
    ).toEqual(routed({ model: TERRA, escalated: true, fromModel: SONNET, cause: "subagent" }))
  })

  it("a settled run (no active model) falls back to persona.model", () => {
    expect(
      resolveTurnModel(persona, {
        purpose: { kind: "catch_up" },
        supersededSession: null,
        activeSubagentModel: null,
        ...unpinned,
      })
    ).toEqual(routed({ model: SONNET, escalated: false }))
  })
})

describe("resolveTurnModel residency", () => {
  const isSingleRegion = (model: string) => model === SAVANT
  const rules: {
    name: string
    persona: { model: string; escalationModel: string | null }
    context: Omit<
      TurnModelContext,
      "residencyPinned" | "isSingleRegion" | "routesFor" | "providerFailedRoute" | "tierOf" | "entitlements"
    >
    chosen: string
    pinnedRuns: string
  }[] = [
    {
      name: "persona model",
      persona: { model: SAVANT, escalationModel: OPUS },
      context: { purpose: { kind: "mention" }, supersededSession: null },
      chosen: SAVANT,
      pinnedRuns: HAIKU,
    },
    {
      name: "escalation model",
      persona: { model: SONNET, escalationModel: SAVANT },
      context: { purpose: supersede, supersededSession: { responseValidationFailed: true } },
      chosen: SAVANT,
      pinnedRuns: SONNET,
    },
    {
      name: "subagent model",
      persona,
      context: { purpose: { kind: "catch_up" }, supersededSession: null, activeSubagentModel: SAVANT },
      chosen: SAVANT,
      pinnedRuns: persona.model,
    },
  ]

  for (const rule of rules) {
    it(`pinned: a single-region ${rule.name} gives way to the persona's model, or the fallback when that is it`, () => {
      expect(
        resolveTurnModel(rule.persona, {
          ...rule.context,
          residencyPinned: true,
          isSingleRegion,
          routesFor: oneRoute,
          ...standardModels,
          providerFailedRoute: null,
        })
      ).toEqual(routed({ model: rule.pinnedRuns, escalated: true, fromModel: rule.chosen, cause: "residency_pinned" }))
    })

    it(`unpinned: a single-region ${rule.name} runs as chosen`, () => {
      expect(
        resolveTurnModel(rule.persona, {
          ...rule.context,
          residencyPinned: false,
          isSingleRegion,
          routesFor: oneRoute,
          ...standardModels,
          providerFailedRoute: null,
        }).model
      ).toBe(rule.chosen)
    })
  }

  it("pinned: a single-region escalation model on a single-region persona model runs the fallback", () => {
    expect(
      resolveTurnModel(
        { model: OPUS, escalationModel: SAVANT },
        {
          purpose: supersede,
          supersededSession: { responseValidationFailed: true },
          residencyPinned: true,
          isSingleRegion: (model) => model === SAVANT || model === OPUS,
          routesFor: oneRoute,
          ...standardModels,
          providerFailedRoute: null,
        }
      )
    ).toEqual(routed({ model: HAIKU, escalated: true, fromModel: SAVANT, cause: "residency_pinned" }))
  })
})

describe("resolveTurnModel provider failure", () => {
  const isSingleRegion = (model: string) => model === SAVANT
  const mention = { purpose: { kind: "mention" } as TurnPurpose, supersededSession: null }
  const cases: {
    name: string
    persona: { model: string; escalationModel: string | null }
    residencyPinned: boolean
    providerFailedRoute: string | null
    expected: ChosenTurnModel
  }[] = [
    {
      name: "should run the chosen model when no attempt failed on a provider",
      persona,
      residencyPinned: false,
      providerFailedRoute: null,
      expected: { model: SONNET, escalated: false },
    },
    {
      name: "should run the fallback when the chosen model's provider failed",
      persona,
      residencyPinned: false,
      providerFailedRoute: SONNET,
      expected: { model: HAIKU, escalated: true, fromModel: SONNET, cause: "provider_failed" },
    },
    {
      name: "should run the chosen model again when the fallback's provider failed",
      persona,
      residencyPinned: false,
      providerFailedRoute: HAIKU,
      expected: { model: SONNET, escalated: false },
    },
    {
      name: "should run the secondary fallback when the chosen model is the primary fallback and failed",
      persona: { model: HAIKU, escalationModel: null },
      residencyPinned: false,
      providerFailedRoute: HAIKU,
      expected: { model: LUNA, escalated: true, fromModel: HAIKU, cause: "provider_failed" },
    },
    {
      name: "should run the single-region model's fallback when it failed in an unpinned workspace",
      persona: { model: SAVANT, escalationModel: null },
      residencyPinned: false,
      providerFailedRoute: SAVANT,
      expected: { model: HAIKU, escalated: true, fromModel: SAVANT, cause: "provider_failed" },
    },
    {
      name: "should run the residency fallback's fallback when the residency fallback failed",
      persona: { model: SAVANT, escalationModel: null },
      residencyPinned: true,
      providerFailedRoute: HAIKU,
      expected: { model: LUNA, escalated: true, fromModel: HAIKU, cause: "provider_failed" },
    },
    {
      name: "should return to the residency fallback when its fallback failed",
      persona: { model: SAVANT, escalationModel: null },
      residencyPinned: true,
      providerFailedRoute: LUNA,
      expected: { model: HAIKU, escalated: true, fromModel: SAVANT, cause: "residency_pinned" },
    },
    {
      name: "should keep the residency fallback when the single-region model is the one recorded as failed",
      persona: { model: SAVANT, escalationModel: null },
      residencyPinned: true,
      providerFailedRoute: SAVANT,
      expected: { model: HAIKU, escalated: true, fromModel: SAVANT, cause: "residency_pinned" },
    },
  ]

  for (const c of cases) {
    it(c.name, () => {
      expect(
        resolveTurnModel(c.persona, {
          ...mention,
          residencyPinned: c.residencyPinned,
          isSingleRegion,
          routesFor: oneRoute,
          ...standardModels,
          providerFailedRoute: c.providerFailedRoute && via(c.providerFailedRoute),
        })
      ).toEqual(routed(c.expected))
    })
  }

  it("should never run a single-region model in a pinned workspace whatever failed", () => {
    const models = [SAVANT, SONNET, OPUS, HAIKU, LUNA]
    const chosen = models.flatMap((model) =>
      [null, ...models].flatMap((providerFailedRoute) =>
        [null, SAVANT].map(
          (activeSubagentModel) =>
            resolveTurnModel(
              { model, escalationModel: SAVANT },
              {
                purpose: supersede,
                supersededSession: { responseValidationFailed: true },
                activeSubagentModel,
                residencyPinned: true,
                isSingleRegion,
                routesFor: oneRoute,
                ...standardModels,
                providerFailedRoute: providerFailedRoute && via(providerFailedRoute),
              }
            ).model
        )
      )
    )
    expect(chosen.filter(isSingleRegion)).toEqual([])
  })
})

describe("resolveTurnModel when a model has more than one route", () => {
  const DIRECT_HAIKU = "anthropic:claude-haiku-5-5"
  const routesFor = (model: string) => (model === HAIKU ? [DIRECT_HAIKU, via(HAIKU)] : oneRoute(model))
  const run = (providerFailedRoute: string | null) =>
    resolveTurnModel(
      { model: HAIKU, escalationModel: null },
      {
        purpose: { kind: "mention" },
        supersededSession: null,
        residencyPinned: false,
        isSingleRegion: () => false,
        routesFor,
        ...standardModels,
        providerFailedRoute,
      }
    )

  it("should take the first route, retry the same model on its next route, then fall back to another model", () => {
    expect({
      fresh: run(null),
      directFailed: run(DIRECT_HAIKU),
      everyRouteFailed: run(via(HAIKU)),
    }).toEqual({
      fresh: { model: HAIKU, escalated: false, route: DIRECT_HAIKU },
      directFailed: { model: HAIKU, escalated: false, route: via(HAIKU) },
      everyRouteFailed: { model: LUNA, escalated: true, fromModel: HAIKU, cause: "provider_failed", route: via(LUNA) },
    })
  })
})

describe("resolveTurnModel when every route of the model failed", () => {
  const direct = (model: string) => `anthropic:${model.slice("anthropic/".length)}`
  const routesFor = (model: string) => (model.startsWith("anthropic/") ? [direct(model), via(model)] : oneRoute(model))

  it("should run the fallback model away from the provider that failed last", () => {
    expect(
      resolveTurnModel(
        { model: SONNET, escalationModel: null },
        {
          purpose: { kind: "mention" },
          supersededSession: null,
          residencyPinned: false,
          isSingleRegion: () => false,
          routesFor,
          ...standardModels,
          providerFailedRoute: direct(SONNET),
        }
      )
    ).toEqual({ model: SONNET, escalated: false, route: via(SONNET) })
    expect(
      resolveTurnModel(
        { model: SONNET, escalationModel: null },
        {
          purpose: { kind: "mention" },
          supersededSession: null,
          residencyPinned: false,
          isSingleRegion: () => false,
          routesFor: (model) => (model === SONNET ? [via(SONNET), direct(SONNET)] : routesFor(model)),
          ...standardModels,
          providerFailedRoute: direct(SONNET),
        }
      )
    ).toEqual({ model: HAIKU, escalated: true, fromModel: SONNET, cause: "provider_failed", route: via(HAIKU) })
  })

  it("should try the fallback model's next route before returning to the chosen model", () => {
    const resolveAfter = (failed: string) =>
      resolveTurnModel(
        { model: SONNET, escalationModel: null },
        {
          purpose: { kind: "mention" },
          supersededSession: null,
          residencyPinned: false,
          isSingleRegion: () => false,
          routesFor,
          ...standardModels,
          providerFailedRoute: failed,
        }
      )
    const switched = { model: HAIKU, escalated: true, fromModel: SONNET, cause: "provider_failed" } as const
    expect([resolveAfter(via(SONNET)), resolveAfter(direct(HAIKU)), resolveAfter(via(HAIKU))]).toEqual([
      { ...switched, route: direct(HAIKU) },
      { ...switched, route: via(HAIKU) },
      { model: SONNET, escalated: false, route: direct(SONNET) },
    ])
  })
})

describe("resolveTurnModel on a deployment without the model's provider", () => {
  const routesFor = (model: string) => (model === SAVANT ? [] : oneRoute(model))
  const context = { purpose: { kind: "mention" } as TurnPurpose, supersededSession: null, isSingleRegion: () => false }

  it("should run the fallback for a model the deployment cannot run", () => {
    expect(
      resolveTurnModel(
        { model: SAVANT, escalationModel: null },
        { ...context, ...standardModels, residencyPinned: false, routesFor, providerFailedRoute: null }
      )
    ).toEqual(routed({ model: HAIKU, escalated: true, fromModel: SAVANT, cause: "model_unavailable" }))
  })
})

describe("resolveTurnModel on a model the workspace has not opted into", () => {
  const PREMIUM = "anthropic/claude-opus-5.5"
  const LOCKED = "anthropic/claude-fable-5.2"
  const registry = createModelRegistry()
  const run = (model: string, entitlements: { premiumModels: boolean; lockedModels: boolean }) =>
    resolveTurnModel(
      { model, escalationModel: null },
      {
        purpose: { kind: "mention" },
        supersededSession: null,
        residencyPinned: false,
        isSingleRegion: () => false,
        routesFor: oneRoute,
        tierOf: (id) => registry.getTier(id),
        entitlements,
        providerFailedRoute: null,
      }
    )

  it("should fall back from a premium or locked persona model until the workspace opts in", () => {
    const none = { premiumModels: false, lockedModels: false }
    const all = { premiumModels: true, lockedModels: true }
    expect({
      premiumOff: run(PREMIUM, none),
      premiumOn: run(PREMIUM, { ...none, premiumModels: true }),
      lockedOff: run(LOCKED, { ...all, lockedModels: false }),
      lockedOn: run(LOCKED, { ...none, lockedModels: true }),
    }).toEqual({
      premiumOff: routed({ model: HAIKU, escalated: true, fromModel: PREMIUM, cause: "premium_disabled" }),
      premiumOn: routed({ model: PREMIUM, escalated: false }),
      lockedOff: routed({ model: HAIKU, escalated: true, fromModel: LOCKED, cause: "plan_locked" }),
      lockedOn: routed({ model: LOCKED, escalated: false }),
    })
  })
})

describe("fallbackModelFor", () => {
  it("should only fall back to registered standard models that run regionally", () => {
    const registry = createModelRegistry()
    const fallbacks = [fallbackModelFor(SAVANT), fallbackModelFor(HAIKU)]
    expect(
      fallbacks.map((model) => ({
        model,
        known: registry.getCapabilities(model) !== undefined,
        singleRegion: registry.isSingleRegion(model),
        tier: registry.getTier(model),
      }))
    ).toEqual([
      { model: HAIKU, known: true, singleRegion: false, tier: "standard" },
      { model: LUNA, known: true, singleRegion: false, tier: "standard" },
    ])
  })
})

describe("resolveModelChain", () => {
  const catchUp = { purpose: { kind: "catch_up" } as TurnPurpose, supersededSession: null }

  it("should never place a single-region model when the workspace is residency-pinned", () => {
    const isSingleRegion = (model: string) => model === SAVANT || model === LUNA
    expect({
      pinned: resolveModelChain(
        { model: SAVANT, escalationModel: null },
        { ...catchUp, ...unpinned, residencyPinned: true, isSingleRegion }
      ),
      unpinned: resolveModelChain(
        { model: SAVANT, escalationModel: null },
        { ...catchUp, ...unpinned, isSingleRegion }
      ),
    }).toEqual({
      pinned: [via(HAIKU)],
      unpinned: [via(SAVANT), via(HAIKU), via(LUNA)],
    })
  })

  it("should follow the placed model with its fallbacks in order when the chain is built", () => {
    expect({
      sonnet: resolveModelChain(persona, { ...catchUp, ...unpinned }),
      haiku: resolveModelChain({ model: HAIKU, escalationModel: null }, { ...catchUp, ...unpinned }),
      luna: resolveModelChain({ model: LUNA, escalationModel: null }, { ...catchUp, ...unpinned }),
    }).toEqual({
      sonnet: [via(SONNET), via(HAIKU), via(LUNA)],
      haiku: [via(HAIKU), via(LUNA)],
      luna: [via(LUNA), via(HAIKU)],
    })
  })

  it("should leave out fallbacks the workspace cannot run when the chain is built", () => {
    const routesFor = (model: string) => (model === LUNA ? [] : oneRoute(model))
    expect(resolveModelChain(persona, { ...catchUp, ...unpinned, routesFor })).toEqual([via(SONNET), via(HAIKU)])
  })
})
