import type { OxlintFixtureCase } from "../../eslint/lib/oxlint"

export default {
  "apps/control-plane/src/config.ts": {
    source: "export const port = Number(process.env.PORT) || 3003",
    rule: "eslint-compat/no-restricted-syntax",
  },
  "apps/control-plane/src/features/waitlist/poll.ts": {
    source: "export const poll = () => process.env.AUTH_LOG_POLL_INTERVAL_MS",
    rule: "eslint-compat/no-restricted-syntax",
  },
  "apps/control-plane/src/features/waitlist/from-config.ts": {
    source: "export const poll = (config: { authLogPollIntervalMs: number }) => config.authLogPollIntervalMs",
  },
  "apps/control-plane/src/features/waitlist/poll.test.ts": {
    source: "process.env.AUTH_LOG_POLL_INTERVAL_MS = String(Number(process.env.X) || 1)",
  },
} satisfies Record<string, OxlintFixtureCase>
