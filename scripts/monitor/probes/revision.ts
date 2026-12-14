import { PROD } from "../config"
import { latestRunPerWorkflow, type WorkflowRun } from "../github"
import type { RailwayDeployment } from "../railway"
import type { Finding, Level } from "../types"

export interface PlaneRevision {
  plane: string
  expected: string
  live: string | null
  level: Level
  detail: string
  deployedAt?: string
}

export interface RevisionReport {
  expected: string
  planes: PlaneRevision[]
  findings: Finding[]
  backendDeployedAt: string | null
}

export function shaMatches(expected: string, live: string | null | undefined): boolean {
  if (!live) return false
  const n = Math.min(expected.length, live.length)
  return n >= 7 && expected.slice(0, n) === live.slice(0, n)
}

function includesExpected(expected: string, newer: ReadonlySet<string>, live: string | null): boolean {
  return shaMatches(expected, live) || (live !== null && newer.has(live))
}

function servingDetail(expected: string, live: string | null): string {
  return shaMatches(expected, live)
    ? "serving expected sha"
    : `serving ${short(live)}, which includes ${short(expected)}`
}

export function short(sha: string | null | undefined): string {
  return sha ? sha.slice(0, 8) : "unknown"
}

export function summarizeRailway(
  deployments: RailwayDeployment[]
): Map<string, { newest: RailwayDeployment; serving: RailwayDeployment | null }> {
  const out = new Map<string, { newest: RailwayDeployment; serving: RailwayDeployment | null }>()
  const sorted = [...deployments].sort((a, b) => b.createdAt.localeCompare(a.createdAt))
  for (const d of sorted) {
    const cur = out.get(d.service)
    if (!cur) out.set(d.service, { newest: d, serving: d.status === "SUCCESS" ? d : null })
    else if (!cur.serving && d.status === "SUCCESS") cur.serving = d
  }
  return out
}

const IN_PROGRESS = ["BUILDING", "DEPLOYING", "INITIALIZING", "QUEUED", "WAITING"]

export function evaluateRailwayPlane(
  service: string,
  expected: string,
  entry: { newest: RailwayDeployment; serving: RailwayDeployment | null } | undefined,
  newer: ReadonlySet<string> = new Set(),
  expectedSkipped = false
): PlaneRevision {
  if (!entry) return { plane: service, expected, live: null, level: "fail", detail: "no deployments found" }
  const { newest, serving } = entry
  const live = serving?.sha ?? null
  const base = { plane: service, expected, live, deployedAt: newest.createdAt }
  if (newest.status === "SUCCESS") {
    if (includesExpected(expected, newer, newest.sha)) {
      return { ...base, level: "ok", detail: servingDetail(expected, newest.sha) }
    }
    return {
      ...base,
      level: "pending",
      detail: `serving ${short(newest.sha)}; no deployment for ${short(expected)} yet`,
    }
  }
  if (newest.status === "SKIPPED") {
    if (expectedSkipped || shaMatches(expected, newest.sha)) {
      return {
        ...base,
        level: "ok",
        detail: `${short(expected)} skipped (${newest.skippedReason ?? "no changes"}); serving ${short(live)}`,
      }
    }
    if (includesExpected(expected, newer, live)) {
      return {
        ...base,
        level: "ok",
        detail: `newest deployment ${short(newest.sha)} skipped; ${servingDetail(expected, live)}`,
      }
    }
    return {
      ...base,
      level: "pending",
      detail: `newest deployment ${short(newest.sha)} skipped; no deployment for ${short(expected)} yet; serving ${short(live)}`,
    }
  }
  if (IN_PROGRESS.includes(newest.status)) {
    return {
      ...base,
      level: "pending",
      detail: `${newest.status.toLowerCase()} ${short(newest.sha)}; serving ${short(live)}`,
    }
  }
  if (newest.status === "FAILED" || newest.status === "CRASHED") {
    return {
      ...base,
      level: "fail",
      detail: `newest deployment ${short(newest.sha)} ${newest.status}; serving ${short(live)}`,
    }
  }
  return {
    ...base,
    level: includesExpected(expected, newer, live) ? "ok" : "warn",
    detail: `newest ${newest.status.toLowerCase()}; serving ${short(live)}`,
  }
}

export function evaluateFrontendPlane(
  expected: string,
  version: { version: string; builtAt?: string } | null,
  runs: WorkflowRun[],
  newer: ReadonlySet<string> = new Set()
): PlaneRevision {
  const live = version?.version ?? null
  const base = { plane: "frontend", expected, live }
  if (includesExpected(expected, newer, live)) {
    return { ...base, level: "ok", detail: `version.json ${servingDetail(expected, live)}` }
  }
  const byName = latestRunPerWorkflow(runs)
  const ci = byName.get(PROD.frontendWorkflows.ci)
  const deploy = byName.get(PROD.frontendWorkflows.deploy)
  const serving = `serving ${short(live)}`
  if (!ci) return { ...base, level: "pending", detail: `${serving}; no CI run for ${short(expected)} yet` }
  if (ci.status !== "completed") return { ...base, level: "pending", detail: `${serving}; CI ${ci.status}` }
  if (ci.conclusion !== "success") {
    return {
      ...base,
      level: "fail",
      detail: `${serving}; CI ${ci.conclusion}, so ${PROD.frontendWorkflows.deploy} will not run (${ci.url})`,
    }
  }
  if (!deploy) return { ...base, level: "pending", detail: `${serving}; CI green, deploy not started` }
  if (deploy.status !== "completed") return { ...base, level: "pending", detail: `${serving}; deploy ${deploy.status}` }
  if (deploy.conclusion === "success") {
    return {
      ...base,
      level: "warn",
      detail: `${serving}; deploy succeeded but version.json disagrees (CDN cache, or main moved on?)`,
    }
  }
  return { ...base, level: "fail", detail: `${serving}; deploy ${deploy.conclusion} (${deploy.url})` }
}

export function buildRevisionReport(params: {
  expected: string
  deployments: RailwayDeployment[] | null
  railwayIssue?: { level: "skipped" | "pending"; detail: string }
  frontendVersion: { version: string; builtAt?: string } | null
  runs: WorkflowRun[]
  newer?: ReadonlySet<string>
}): RevisionReport {
  const summary = summarizeRailway(params.deployments ?? [])
  const skippedAtExpected = new Set(
    (params.deployments ?? [])
      .filter((d) => d.status === "SKIPPED" && shaMatches(params.expected, d.sha))
      .map((d) => d.service)
  )
  const planes: PlaneRevision[] = [
    evaluateFrontendPlane(params.expected, params.frontendVersion, params.runs, params.newer),
    ...PROD.revisionServices.map((s) =>
      params.deployments
        ? evaluateRailwayPlane(s, params.expected, summary.get(s), params.newer, skippedAtExpected.has(s))
        : {
            plane: s,
            expected: params.expected,
            live: null,
            level: params.railwayIssue?.level ?? ("skipped" as const),
            detail: params.railwayIssue?.detail ?? "Railway not queried (RAILWAY_READONLY_TOKEN missing)",
          }
    ),
  ]
  const findings: Finding[] = planes
    .filter((p) => p.level !== "ok")
    .map((p) => ({ level: p.level, id: `revision.${p.plane}`, message: `${p.plane}: ${p.detail}` }))
  const backend = summary.get("backend")
  return { expected: params.expected, planes, findings, backendDeployedAt: backend?.serving?.createdAt ?? null }
}
