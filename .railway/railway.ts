import { defineRailway, project, service } from "railway/iac"
import { sourceForTarget } from "./target.ts"

export const partial = "enclave"

export default defineRailway((ctx) => {
  const source = sourceForTarget(ctx)
  const enclave = service("enclave", {
    source,
    build: {
      buildEnvironment: "V3",
      builder: "RAILPACK",
      watchPatterns: [
        "package.json",
        "bun.lock",
        ".dockerignore",
        "Dockerfile.enclave",
        "patches/**",
        "apps/*/package.json",
        "apps/enclave/**",
        "packages/*/package.json",
        "packages/types/**",
        "packages/prosemirror/**",
        "packages/crypto/**",
        "packages/agent-runtime/**",
      ],
    },
    healthcheck: "/readyz",
    replicas: { "europe-west4-drams3a": 1 },
  })

  const pgCacheDrop = service("pg-cache-drop", {
    source,
    build: {
      builder: "DOCKERFILE",
      dockerfilePath: "Dockerfile.pg-cache-drop",
      watchPatterns: ["apps/pg-cache-drop/**", "Dockerfile.pg-cache-drop"],
    },
    deploy: {
      cronSchedule: "15 */4 * * *",
      restartPolicyType: "NEVER",
    },
    replicas: { "europe-west4-drams3a": 1 },
  })

  return project("threa", {
    variables: { managed: false },
    resources: [enclave, pgCacheDrop],
  })
})
