import {
  PUSH_RECEIPT_STAGES,
  PUSH_RECEIPT_TOKEN_PATTERN,
  pushReceiptPath,
  type PushReceiptRequest,
  type PushReceiptStage,
  type PushReceiptSuppressionReason,
} from "@threahq/types"

export const PUSH_RECEIPT_TIMEOUT_MS = 5_000

const WORKSPACE_ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/

type TerminalStage = Exclude<PushReceiptStage, typeof PUSH_RECEIPT_STAGES.RECEIVED>

export interface PushReceiptDeps {
  origin: string
  fetch: (url: string, init: RequestInit) => Promise<Response>
  hold: (report: Promise<void>) => void
  timeoutMs?: number
}

export interface PushReceipt {
  received(): void
  settle(stage: TerminalStage, reason?: PushReceiptSuppressionReason): void
}

export function createPushReceipt(
  data: { workspaceId?: unknown; receipt?: unknown },
  deps: PushReceiptDeps
): PushReceipt | null {
  const token = (data.receipt as { token?: unknown } | null | undefined)?.token
  const workspaceId = data.workspaceId
  if (typeof token !== "string" || !PUSH_RECEIPT_TOKEN_PATTERN.test(token)) return null
  if (typeof workspaceId !== "string" || !WORKSPACE_ID_PATTERN.test(workspaceId)) return null
  const url = new URL(pushReceiptPath(workspaceId), deps.origin)
  if (url.origin !== new URL(deps.origin).origin) return null

  const timeoutMs = deps.timeoutMs ?? PUSH_RECEIPT_TIMEOUT_MS
  const send = async (body: PushReceiptRequest): Promise<void> => {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), timeoutMs)
    try {
      await deps.fetch(url.href, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
        credentials: "omit",
        redirect: "error",
        referrerPolicy: "no-referrer",
        cache: "no-store",
        signal: controller.signal,
      })
    } catch {
    } finally {
      clearTimeout(timer)
    }
  }

  let settled = false
  return {
    received() {
      deps.hold(send({ token, stage: PUSH_RECEIPT_STAGES.RECEIVED }))
    },
    settle(stage, reason) {
      if (settled) return
      settled = true
      deps.hold(send(reason ? { token, stage, reason } : { token, stage }))
    },
  }
}

export async function trackNotificationCreation(receipt: PushReceipt | null, show: Promise<unknown>): Promise<void> {
  try {
    await show
  } catch (error) {
    receipt?.settle(PUSH_RECEIPT_STAGES.CREATION_FAILED)
    throw error
  }
  receipt?.settle(PUSH_RECEIPT_STAGES.NOTIFICATION_CREATED)
}
