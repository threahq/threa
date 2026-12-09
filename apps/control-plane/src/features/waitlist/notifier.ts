import { logger, responseTextOrEmpty } from "@threahq/backend-common"

export interface WaitlistSignup {
  id: string
  email: string
  source: string | null
}

export interface WaitlistNotifier {
  notifySignup(signup: WaitlistSignup): Promise<void>
}

const REQUEST_TIMEOUT_MS = 10_000

function buildContent(signup: WaitlistSignup): string {
  const from = signup.source ? ` · from \`${signup.source}\`` : ""
  return `**New waitlist signup**\n\n\`${signup.email}\`${from}`
}

export class ThreaWaitlistNotifier implements WaitlistNotifier {
  private url: string
  private apiKey: string

  constructor(deps: { apiBaseUrl: string; apiKey: string; workspaceId: string; streamId: string }) {
    const base = deps.apiBaseUrl.replace(/\/+$/, "")
    this.url = `${base}/api/v1/workspaces/${deps.workspaceId}/streams/${deps.streamId}/messages`
    this.apiKey = deps.apiKey
  }

  async notifySignup(signup: WaitlistSignup): Promise<void> {
    const payload = {
      content: buildContent(signup),
      clientMessageId: `waitlist:${signup.id}`,
      metadata: {
        source: "waitlist",
        "waitlist.id": signup.id,
        ...(signup.source ? { "waitlist.source": signup.source } : {}),
      },
    }

    const res = await fetch(this.url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${this.apiKey}`,
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    })

    if (!res.ok) {
      const body = await responseTextOrEmpty(res)
      throw new Error(`Threa API returned ${res.status}: ${body}`)
    }
  }
}

export class StubWaitlistNotifier implements WaitlistNotifier {
  async notifySignup(signup: WaitlistSignup): Promise<void> {
    logger.debug({ waitlistId: signup.id }, "Waitlist signup notification (stub, not posted)")
  }
}
