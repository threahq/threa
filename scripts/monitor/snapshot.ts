import { PROD, THRESHOLDS } from "./config"
import { ReadProxyClient } from "./db"
import type { Credentials } from "./env"
import { descendsFrom, remoteMainSha, runsForCommit, type ExecLike } from "./github"
import { timedFetch, type FetchLike } from "./http"
import { RailwayClient, type RailwayDeployment } from "./railway"
import { probeLiveness, type LivenessReport } from "./probes/liveness"
import { probeLogs, type LogReport } from "./probes/logs"
import { probePipelines, type PipelineReport } from "./probes/pipelines"
import { probePush, type PushReport } from "./probes/push"
import { probeResources, type ResourceReport } from "./probes/resources"
import { buildRevisionReport, shaMatches, summarizeRailway, type RevisionReport } from "./probes/revision"
import { makeWindow, worst, type Finding, type Level, type Window } from "./types"

export interface Deps {
  fetchImpl: FetchLike
  exec: ExecLike
  creds: Credentials
  now: () => Date
}

export interface SectionError {
  section: string
  error: string
}

export type Section = "revision" | "liveness" | "pipelines" | "push" | "logs" | "resources"

export interface Snapshot {
  at: string
  expectedSha: string | null
  window: Window
  revision: RevisionReport | null
  liveness: LivenessReport | null
  pipelines: PipelineReport | null
  push: PushReport | null
  logs: LogReport | null
  resources: ResourceReport | null
  errors: SectionError[]
  findings: Finding[]
  level: Level
}

export interface SnapshotOptions {
  sha?: string
  since?: string
  sections: Set<Section>
}

export function clients(deps: Deps): { railway: RailwayClient | null; db: ReadProxyClient | null } {
  const railway = deps.creds.RAILWAY_READONLY_TOKEN
    ? new RailwayClient(deps.creds.RAILWAY_READONLY_TOKEN, deps.fetchImpl)
    : null
  const db =
    deps.creds.DB_READ_PROXY_URL && deps.creds.DB_READ_PROXY_SECRET
      ? new ReadProxyClient(deps.creds.DB_READ_PROXY_URL, deps.creds.DB_READ_PROXY_SECRET, deps.fetchImpl)
      : null
  return { railway, db }
}

export async function fetchFrontendVersion(
  fetchImpl: FetchLike,
  cacheBuster: string
): Promise<{ version: string; builtAt?: string } | null> {
  const res = await timedFetch(fetchImpl, `${PROD.frontendUrl}/version.json?cb=${cacheBuster}`)
  if (res.status !== 200) return null
  try {
    const parsed = JSON.parse(res.body) as { version?: unknown; builtAt?: unknown }
    return typeof parsed.version === "string"
      ? { version: parsed.version, builtAt: typeof parsed.builtAt === "string" ? parsed.builtAt : undefined }
      : null
  } catch {
    return null
  }
}

export async function resolveExpectedSha(deps: Deps, sha?: string): Promise<string> {
  if (sha) return sha
  return remoteMainSha(deps.exec)
}

type RailwayIssue = { level: "skipped" | "pending"; detail: string }

async function listDeployments(
  railway: RailwayClient | null,
  errors: SectionError[]
): Promise<{ deployments: RailwayDeployment[] | null; railwayIssue?: RailwayIssue }> {
  if (!railway) {
    errors.push({ section: "railway", error: "RAILWAY_READONLY_TOKEN missing; Railway planes skipped" })
    return {
      deployments: null,
      railwayIssue: { level: "skipped", detail: "Railway not queried (RAILWAY_READONLY_TOKEN missing)" },
    }
  }
  try {
    return { deployments: await railway.listDeployments() }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    errors.push({ section: "railway", error: message })
    return {
      deployments: null,
      railwayIssue: { level: "pending", detail: `Railway query failed, will retry: ${message.slice(0, 120)}` },
    }
  }
}

export async function takeRevision(
  deps: Deps,
  expectedSha: string
): Promise<{ revision: RevisionReport; deployments: RailwayDeployment[] | null; errors: SectionError[] }> {
  const { railway } = clients(deps)
  const errors: SectionError[] = []
  const cacheBuster = String(deps.now().getTime())
  const [railwayResult, frontendVersion, runs] = await Promise.all([
    listDeployments(railway, errors),
    fetchFrontendVersion(deps.fetchImpl, cacheBuster),
    runsForCommit(deps.exec, PROD.githubRepo, expectedSha).catch((error: Error) => {
      errors.push({ section: "github", error: error.message })
      return []
    }),
  ])
  const { deployments, railwayIssue } = railwayResult
  const liveShas = [...summarizeRailway(deployments ?? []).values()].flatMap(({ newest, serving }) => [
    newest.sha,
    serving?.sha,
  ])
  const newer = await shasDescendingFrom(deps, expectedSha, [frontendVersion?.version, ...liveShas], errors)
  const revision = buildRevisionReport({
    expected: expectedSha,
    deployments,
    railwayIssue,
    frontendVersion,
    runs,
    newer,
  })
  return { revision, deployments, errors }
}

async function shasDescendingFrom(
  deps: Deps,
  expectedSha: string,
  candidates: (string | null | undefined)[],
  errors: SectionError[]
): Promise<Set<string>> {
  const unique = new Set(candidates.filter((sha): sha is string => !!sha && !shaMatches(expectedSha, sha)))
  const newer = new Set<string>()
  await Promise.all(
    [...unique].map(async (sha) => {
      try {
        if (await descendsFrom(deps.exec, PROD.githubRepo, expectedSha, sha)) newer.add(sha)
      } catch (error) {
        errors.push({ section: "github", error: error instanceof Error ? error.message : String(error) })
      }
    })
  )
  return newer
}

export async function takeSnapshot(deps: Deps, opts: SnapshotOptions): Promise<Snapshot> {
  const now = deps.now()
  const { railway, db } = clients(deps)
  const errors: SectionError[] = []

  let expectedSha: string | null = null
  let revision: RevisionReport | null = null
  let deployments: RailwayDeployment[] | null = null
  if (opts.sections.has("revision")) {
    expectedSha = await resolveExpectedSha(deps, opts.sha)
    const taken = await takeRevision(deps, expectedSha)
    revision = taken.revision
    deployments = taken.deployments
    errors.push(...taken.errors)
  } else if (opts.sections.has("liveness") || !opts.since) {
    deployments = (await listDeployments(railway, errors)).deployments
  }

  const backendDeployedAt =
    revision?.backendDeployedAt ?? summarizeRailway(deployments ?? []).get("backend")?.serving?.createdAt ?? null
  const sinceIso = opts.since ?? backendDeployedAt ?? new Date(now.getTime() - THRESHOLDS.minWindowMs).toISOString()
  let label = "last 30m (no deploy time)"
  if (opts.since) label = "since --since"
  else if (backendDeployedAt) label = "since backend deploy"
  const window = makeWindow(new Date(sinceIso), now, THRESHOLDS.minWindowMs, label)

  const guard = async <T>(section: Section, run: () => Promise<T>): Promise<T | null> => {
    if (!opts.sections.has(section)) return null
    try {
      return await run()
    } catch (error) {
      errors.push({ section, error: error instanceof Error ? error.message : String(error) })
      return null
    }
  }

  const [liveness, pipelines, push, logs, resources] = await Promise.all([
    guard("liveness", () =>
      probeLiveness({
        fetchImpl: deps.fetchImpl,
        creds: deps.creds,
        deployments: deployments ?? [],
        cacheBuster: String(now.getTime()),
      })
    ),
    guard("pipelines", async () => {
      if (!db) throw new Error("DB_READ_PROXY_URL/SECRET missing; pipelines skipped")
      return probePipelines(db, window)
    }),
    guard("push", async () => {
      if (!db) throw new Error("DB_READ_PROXY_URL/SECRET missing; push skipped")
      return probePush(db, window)
    }),
    guard("logs", async () => {
      if (!railway) throw new Error("RAILWAY_READONLY_TOKEN missing; logs skipped")
      return probeLogs(railway, window)
    }),
    guard("resources", async () => {
      if (!railway) throw new Error("RAILWAY_READONLY_TOKEN missing; resources skipped")
      return probeResources(railway, window)
    }),
  ])

  const findings: Finding[] = [
    ...(revision?.findings ?? []),
    ...(liveness?.findings ?? []),
    ...(pipelines?.findings ?? []),
    ...(push?.findings ?? []),
    ...(logs?.findings ?? []),
    ...(resources?.findings ?? []),
    ...errors.map((sectionError) => ({
      level: "warn" as Level,
      id: `error.${sectionError.section}`,
      message: `${sectionError.section}: ${sectionError.error}`,
    })),
  ]
  return {
    at: now.toISOString(),
    expectedSha,
    window,
    revision,
    liveness,
    pipelines,
    push,
    logs,
    resources,
    errors,
    findings,
    level: worst(findings.map((finding) => finding.level)),
  }
}
