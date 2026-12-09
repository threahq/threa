import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { waitFor } from "@testing-library/react"
import { installFakeCaches, uninstallFakeCaches } from "@/test/fake-caches"
import { createNotificationLanding, installNotificationLandingResume } from "./notification-landing"
import { stashNotificationTarget } from "./notification-target-storage"

const TARGET = "/w/ws_1/s/stream_1?m=msg_1"

describe("installNotificationLandingResume", () => {
  let uninstall = () => {}

  beforeEach(installFakeCaches)
  afterEach(() => {
    uninstall()
    uninstallFakeCaches()
  })

  it("should land on the stashed notification target when the page is restored from bfcache", async () => {
    const calls: Array<{ url: string; replace: boolean }> = []
    let current = "/"
    const land = createNotificationLanding({
      navigate: (url, options) => {
        calls.push({ url, replace: options.replace })
        current = url
      },
      currentUrl: () => current,
      hasHistoryBeneath: () => true,
    })
    uninstall = installNotificationLandingResume(() => void land())
    await stashNotificationTarget({ url: TARGET })

    window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true }))

    await waitFor(() => expect(calls).toEqual([{ url: TARGET, replace: false }]))
  })
})
