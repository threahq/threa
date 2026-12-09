import { z } from "zod"

export const GITHUB_REFRESH_EVENT_TYPES = ["pull_request", "pull_request_review", "issues"] as const

export const GITHUB_INSTALLATION_EVENT_TYPE = "installation"

export const GITHUB_INSTALLATION_REPOSITORIES_EVENT_TYPE = "installation_repositories"

export const githubWebhookEventSchema = z.object({
  deliveryGuid: z.string().min(1),
  eventType: z.string().min(1),
  action: z.string().nullable(),
  installationId: z.string().nullable(),
  repositoryFullName: z.string().nullable(),
  payload: z.record(z.string(), z.unknown()),
})
