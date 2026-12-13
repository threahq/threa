import type { SessionStarterClient, StartableSession } from "@threahq/harness-client"

export interface ThreaTarget {
  baseUrl: string
  workspaceId: string
  apiKey: string
}

function threaRequest(target: ThreaTarget, path: string, init: { method: string; body?: string }): Promise<Response> {
  return fetch(`${target.baseUrl}/api/v1/workspaces/${target.workspaceId}${path}`, {
    ...init,
    signal: AbortSignal.timeout(10_000),
    headers: { "content-type": "application/json", authorization: `Bearer ${target.apiKey}` },
  })
}

export function postThrea(target: ThreaTarget, path: string, body: unknown): Promise<Response> {
  return threaRequest(target, path, { method: "POST", body: JSON.stringify(body) })
}

export async function failureExcerpt(response: Response): Promise<string> {
  const text = await response.text().catch(() => "")
  return `${response.status} ${text.slice(0, 300)}`
}

class ThreaHttpError extends Error {
  constructor(
    readonly status: number,
    message: string
  ) {
    super(message)
    this.name = "ThreaHttpError"
  }
}

async function requireOk(response: Response, purpose: string): Promise<Response> {
  if (!response.ok) throw new ThreaHttpError(response.status, `${purpose}: ${await failureExcerpt(response)}`)
  return response
}

export function sessionStarterClient(target: ThreaTarget): SessionStarterClient {
  return {
    async updatePresence(body) {
      await requireOk(await postThrea(target, "/bot-runtime/presence", body), "posting starter presence")
    },
    async listStartableSessions(starterInstanceId) {
      const path = `/bot-runtime/sessions/startable?starterInstanceId=${encodeURIComponent(starterInstanceId)}`
      const response = await requireOk(await threaRequest(target, path, { method: "GET" }), "listing sessions to start")
      return ((await response.json()) as { data: StartableSession[] }).data
    },
    async reportSessionStartFailed(body) {
      await requireOk(await postThrea(target, "/bot-runtime/sessions/start-failed", body), "reporting a failed start")
    },
  }
}
