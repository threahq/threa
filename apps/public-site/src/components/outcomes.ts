/*
 * The outcomes the developer hub and the recipes index are built from. Each
 * one points at the recipe or guide that gets you there; OutcomePreview.astro
 * renders what it looks like in Threa.
 */
export type OutcomeId = "agent" | "deploy" | "alert" | "memo" | "search" | "delegation" | "sealed"

export interface Outcome {
  id: OutcomeId
  title: string
  note: string
  href: string
}

export const OUTCOMES: Record<OutcomeId, Outcome> = {
  agent: {
    id: "agent",
    title: "Your agent answers when it's mentioned",
    note: "Two commands turn a local command into a bot. It pulls work, so no inbound ports.",
    href: "/developers/recipes#local-agent",
  },
  deploy: {
    id: "deploy",
    title: "Deploys post to #deploys",
    note: "One POST from CI. A stable clientMessageId stops double posts on retry.",
    href: "/developers/recipes#ci-notify",
  },
  alert: {
    id: "alert",
    title: "Alerts from tools you already run",
    note: "Paste a webhook URL into Grafana or PostHog. No API key.",
    href: "/developers/incoming-webhooks",
  },
  memo: {
    id: "memo",
    title: "What was decided, with the messages behind it",
    note: "Search memos, then pull the exact source messages.",
    href: "/developers/recipes#decisions",
  },
  search: {
    id: "search",
    title: "Workspace search in your own tool",
    note: "Semantic or exact, filtered by stream, type, author and date.",
    href: "/developers/recipes#mirror-search",
  },
  delegation: {
    id: "delegation",
    title: "Work Threa hands to your machine",
    note: "Claim a delegation card, report progress, post the result.",
    href: "/developers/recipes#delegations",
  },
  sealed: {
    id: "sealed",
    title: "An agent in an encrypted scratchpad",
    note: "The server stores ciphertext only. The CLI does the crypto.",
    href: "/developers/recipes#sealed-agent",
  },
}
