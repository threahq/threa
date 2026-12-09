export const GITHUB_WEBHOOK_PATH = "/api/integrations/github/webhook"

export const GITHUB_PROVIDER = "github"

export const OUTBOX_GITHUB_WEBHOOK_DISPATCH = "github_webhook_dispatch"

export const GITHUB_WEBHOOK_DELIVERY_STATUS = {
  DISPATCHED: "dispatched",
  NO_ROUTES: "no_routes",
} as const

export const FORWARDED_GITHUB_EVENT_TYPES = [
  "pull_request",
  "pull_request_review",
  "issues",
  "installation",
  "installation_repositories",
] as const

export interface GithubWebhookDispatchPayload {
  deliveryId: string
  region: string
}

export const GITHUB_WEBHOOK_RETENTION_DAYS = 30

export const GITHUB_WEBHOOK_SWEEP_INTERVAL_MS = 60 * 60 * 1000

export const GITHUB_WEBHOOK_SWEEP_BATCH_SIZE = 500
