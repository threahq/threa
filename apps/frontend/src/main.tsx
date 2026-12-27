import { StrictMode } from "react"
import { createRoot } from "react-dom/client"
import { App } from "./App"
import { router } from "./routes"
import {
  SW_MSG_IS_MESSAGE_READ,
  SW_MSG_NOTIFICATION_CLICK,
  SW_MSG_SUBSCRIPTION_CHANGED,
  type IsMessageReadMessage,
} from "./lib/sw-messages"
import { isPushedMessageRead } from "./lib/pushed-message-read"
import { createNotificationLanding, installNotificationLandingResume } from "./lib/notification-landing"
import { hasHistoryBeneath } from "./hooks/use-launch-ancestors"
import { hydrateCollapseCache } from "./lib/markdown/collapse-cache"
import { applyPersistedComposerHeight } from "./lib/composer-height-storage"
import { trackScrollbarGutter } from "./lib/scroll-gutter"
import { installCrashRecovery } from "./lib/crash-recovery"
import { currentAppInstalledAt } from "./lib/app-build"
import { loadEmojiSheets } from "./lib/emoji-sheets"
import { installEmojiCopy } from "./lib/emoji-copy"
import "./hooks/use-input-mode"
import "./index.css"

declare global {
  interface Window {
    __threaEntryLoaded?: () => void
  }
}

window.__threaEntryLoaded?.()

void loadEmojiSheets()
installEmojiCopy()

currentAppInstalledAt()

installCrashRecovery()

applyPersistedComposerHeight()

trackScrollbarGutter()

const landOnNotificationTarget = createNotificationLanding({
  navigate: (url, options) => router.navigate(url, options),
  currentUrl: () => `${window.location.pathname}${window.location.search}`,
  hasHistoryBeneath,
})

void landOnNotificationTarget()
installNotificationLandingResume(() => void landOnNotificationTarget())

navigator.serviceWorker?.addEventListener("message", (event) => {
  if (event.data?.type === SW_MSG_NOTIFICATION_CLICK) {
    const url = event.data.url as string | undefined
    void landOnNotificationTarget(
      url ? { url, workosUserId: event.data.workosUserId as string | undefined } : undefined
    )
  }
  if (event.data?.type === SW_MSG_SUBSCRIPTION_CHANGED) {
    window.dispatchEvent(new CustomEvent("pushsubscriptionchanged"))
  }
  if (event.data?.type === SW_MSG_IS_MESSAGE_READ) {
    const [port] = event.ports
    void isPushedMessageRead((event.data as IsMessageReadMessage).message)
      .catch(() => false)
      .then((read) => port?.postMessage(read))
  }
})

if ("serviceWorker" in navigator) {
  navigator.serviceWorker.register("/sw.js", { scope: "/", updateViaCache: "none" }).catch((err) => {
    console.error("[SW] Registration failed — push and offline updates will not work:", err)
  })
}

void hydrateCollapseCache()

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>
)
