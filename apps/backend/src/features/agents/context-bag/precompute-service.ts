import type { Pool } from "pg"
import { withClient } from "../../../db"
import type { AI, CostContext } from "@threahq/agent-runtime"
import type { ContextIntent, ContextRef, ContextRefKind } from "@threahq/types"
import { HttpError } from "../../../lib/errors"
import { logger } from "../../../lib/logger"
import { assertRefAccess, canonicalRefKey, fetchRef, getIntentConfig } from "./registry"
import { loadOrCreateSummary } from "./resolve"
import type { ResolvedRef } from "./types"

export interface PrecomputeRefsDeps {
  pool: Pool
  ai: AI
}

export interface PrecomputeRefsParams {
  workspaceId: string
  userId: string
  intent: ContextIntent
  refs: ContextRef[]
}

export interface PrecomputedRefResult {
  kind: ContextRefKind
  refKey: string
  fingerprint: string
  tailMessageId: string | null
  status: "ready" | "inline"
  itemCount: number
  inlineChars: number
}

export async function precomputeRefSummaries(
  deps: PrecomputeRefsDeps,
  params: PrecomputeRefsParams
): Promise<PrecomputedRefResult[]> {
  const { pool, ai } = deps
  const { workspaceId, userId, intent, refs } = params

  const config = getIntentConfig(intent)

  const resolveds = await withClient(pool, async (db) => {
    const out: ResolvedRef[] = []
    for (const ref of refs) {
      if (!config.supportedKinds.includes(ref.kind)) {
        throw new HttpError(`Intent "${intent}" does not support ref kind "${ref.kind}"`, {
          status: 422,
          code: "CONTEXT_INTENT_KIND_MISMATCH",
        })
      }
      await assertRefAccess(db, ref, userId, workspaceId)
      const part = await fetchRef(db, workspaceId, ref, { intent })
      out.push({ ref, ...part })
    }
    return out
  })

  const results: PrecomputedRefResult[] = []
  const costContext: CostContext = { workspaceId, userId, origin: "user" }

  for (const resolved of resolveds) {
    const refKey = canonicalRefKey(resolved.ref)
    const inlineChars = resolved.items.reduce((acc, m) => acc + m.contentMarkdown.length, 0)
    const needsSummary = inlineChars > config.inlineCharThreshold && resolved.items.length > 0

    if (needsSummary) {
      await loadOrCreateSummary({
        pool,
        ai,
        costContext,
        workspaceId,
        refKind: resolved.ref.kind,
        refKey,
        fingerprint: resolved.fingerprint,
        inputs: resolved.inputs,
        items: resolved.items,
      })
    }

    results.push({
      kind: resolved.ref.kind,
      refKey,
      fingerprint: resolved.fingerprint,
      tailMessageId: resolved.tailMessageId,
      status: needsSummary ? "ready" : "inline",
      itemCount: resolved.items.length,
      inlineChars,
    })
  }

  logger.info(
    {
      workspaceId,
      intent,
      refCount: results.length,
      readyCount: results.filter((r) => r.status === "ready").length,
    },
    "context-bag precompute: completed"
  )

  return results
}
