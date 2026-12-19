import { defineRailway, github, project, service, volume } from "railway/iac"

export const partial = "recovery"

export default defineRailway((ctx) => {
  const { RAILWAY_PROJECT_ID, RAILWAY_ENVIRONMENT_ID, PG_SERVICE, PG_VOLUME, BACKUP_SERVICE, SOURCE_REPO } = process.env
  if (
    !RAILWAY_PROJECT_ID ||
    !RAILWAY_ENVIRONMENT_ID ||
    ctx.projectId !== RAILWAY_PROJECT_ID ||
    ctx.environmentId !== RAILWAY_ENVIRONMENT_ID
  ) {
    throw new Error("Check the linked Railway project and environment before planning recovery infrastructure")
  }
  if (!PG_SERVICE || !PG_VOLUME || !BACKUP_SERVICE || !SOURCE_REPO) {
    throw new Error("Set PG_SERVICE, PG_VOLUME, BACKUP_SERVICE and SOURCE_REPO from the active deployment")
  }

  const region = "europe-west4-drams3a"
  const data = volume(PG_VOLUME, {
    region,
    sizeMB: 100000,
    allowOnlineResize: true,
    alerts: { usage: { "80": {}, "95": {}, "100": {} } },
  })
  const primary = service(PG_SERVICE, {
    source: github(SOURCE_REPO, { branch: "main", checkSuites: false }),
    build: {
      buildEnvironment: "V3",
      builder: "DOCKERFILE",
      dockerfilePath: "Dockerfile.postgres",
      watchPatterns: ["Dockerfile.postgres"],
    },
    replicas: { [region]: 1 },
    networking: { privateNetworkEndpoint: PG_SERVICE.toLowerCase() },
    volumeMounts: {
      "/var/lib/postgresql/data": { ...data, backupSchedules: ["DAILY", "WEEKLY", "MONTHLY"] },
    },
  })

  // The exporter image is uploaded separately from the isolated exporter directory.
  const backup = service(BACKUP_SERVICE, {
    build: { buildEnvironment: "V3", builder: "RAILPACK" },
    replicas: { [region]: 1 },
    deploy: { cronSchedule: "17 2,14 * * *", restartPolicyType: "NEVER" },
  })
  return project("threa", { variables: { managed: false }, resources: [primary, data, backup] })
})
