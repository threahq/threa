import { github, type RailwayContext } from "railway/iac"

export function sourceForTarget(ctx: RailwayContext) {
  const { RAILWAY_PROJECT_ID, RAILWAY_ENVIRONMENT_ID, SOURCE_REPO } = process.env
  if (
    !RAILWAY_PROJECT_ID ||
    !RAILWAY_ENVIRONMENT_ID ||
    ctx.projectId !== RAILWAY_PROJECT_ID ||
    ctx.environmentId !== RAILWAY_ENVIRONMENT_ID
  ) {
    throw new Error("Check the linked Railway project and environment before planning infrastructure")
  }
  if (!SOURCE_REPO) throw new Error("Set SOURCE_REPO to the GitHub owner/repository for this deployment")
  return github(SOURCE_REPO, { branch: "main", checkSuites: false })
}
