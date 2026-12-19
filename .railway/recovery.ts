import { defineRailway, project, service, volume } from "railway/iac"
import { sourceForTarget } from "./target.ts"

export const partial = "recovery"

export default defineRailway((ctx) => {
  const source = sourceForTarget(ctx)
  const { PG_SERVICE, PG_VOLUME, BACKUP_SERVICE } = process.env
  if (!PG_SERVICE || !PG_VOLUME || !BACKUP_SERVICE) {
    throw new Error("Set PG_SERVICE, PG_VOLUME and BACKUP_SERVICE from the active deployment")
  }

  const region = "europe-west4-drams3a"
  const data = volume(PG_VOLUME, {
    region,
    sizeMB: 100000,
    allowOnlineResize: true,
    alerts: { usage: { "80": {}, "95": {}, "100": {} } },
  })
  const primary = service(PG_SERVICE, {
    source,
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
