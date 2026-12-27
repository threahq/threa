import { SW_MSG_IS_MESSAGE_READ, type IsMessageReadMessage, type PushedMessage } from "./sw-messages"

const READ_REPLY_TIMEOUT_MS = 500

export function allowsSilentPushWhileVisible(userAgent: string): boolean {
  return /Chrome\//.test(userAgent)
}

export function dropsSubscriptionOnSilentPush(userAgent: string): boolean {
  return /AppleWebKit\//.test(userAgent) && !allowsSilentPushWhileVisible(userAgent)
}

interface PageClient {
  visibilityState: DocumentVisibilityState
  postMessage(message: unknown, transfer: Transferable[]): void
}

export async function visiblePageConfirmsRead(
  clients: readonly PageClient[],
  message: PushedMessage,
  timeoutMs = READ_REPLY_TIMEOUT_MS
): Promise<boolean> {
  const visible = clients.filter((client) => client.visibilityState === "visible")
  const answers = await Promise.all(visible.map((client) => askIfRead(client, message, timeoutMs)))
  return answers.includes(true)
}

function askIfRead(client: PageClient, message: PushedMessage, timeoutMs: number): Promise<boolean> {
  return new Promise((resolve) => {
    const { port1, port2 } = new MessageChannel()
    const finish = (read: boolean) => {
      clearTimeout(timer)
      port1.close()
      resolve(read)
    }
    const timer = setTimeout(() => finish(false), timeoutMs)
    port1.onmessage = (event: MessageEvent<unknown>) => finish(event.data === true)
    const question: IsMessageReadMessage = { type: SW_MSG_IS_MESSAGE_READ, message }
    try {
      client.postMessage(question, [port2])
    } catch {
      finish(false)
    }
  })
}
