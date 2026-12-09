import { SW_MSG_NOTIFICATION_CLICK } from "./sw-messages"
import { stashNotificationTarget } from "./notification-target-storage"

interface FocusableClient {
  url: string
  focus(): Promise<unknown>
  postMessage(message: unknown): void
}

export interface NotificationClients {
  matchAll(options: { type: "window"; includeUncontrolled: boolean }): Promise<readonly FocusableClient[]>
  openWindow(url: string): Promise<unknown>
}

export async function openNotificationTarget(
  clients: NotificationClients,
  origin: string,
  targetUrl: string,
  workosUserId: string | undefined
): Promise<void> {
  await stashNotificationTarget({ url: targetUrl, workosUserId })
  try {
    const windows = await clients.matchAll({ type: "window", includeUncontrolled: true })
    for (const client of windows) {
      if (new URL(client.url).origin !== origin) continue
      try {
        await client.focus()
      } catch {
        continue
      }
      client.postMessage({ type: SW_MSG_NOTIFICATION_CLICK, url: targetUrl, workosUserId })
      return
    }
    await clients.openWindow(new URL(targetUrl, origin).href)
  } catch (error) {
    console.warn("[SW] Could not bring the app to the notification's destination:", error)
  }
}
