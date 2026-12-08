import { describe, expect, test } from "bun:test"
import { SLACK_USER_SCOPES } from "../src/oauth/service"

interface Manifest {
  oauth_config: { scopes: Record<string, string[]>; redirect_urls?: string[] }
  settings: { event_subscriptions: { request_url?: string; user_events: string[] }; socket_mode_enabled: boolean }
  features?: unknown
}

const readManifest = async (file: string) =>
  Bun.YAML.parse(await Bun.file(new URL(`../${file}`, import.meta.url)).text()) as Manifest

describe("Slack app manifest", () => {
  test("asks for exactly the user scopes the install requests, and no bot", async () => {
    const manifest = await readManifest("slack-app-manifest.yaml")

    expect({ scopes: manifest.oauth_config.scopes, features: manifest.features }).toEqual({
      scopes: { user: [...SLACK_USER_SCOPES] },
      features: undefined,
    })
  })

  test("the Socket Mode variant differs only in Socket Mode on and no request or redirect URL", async () => {
    const webhook = await readManifest("slack-app-manifest.yaml")
    const socketMode = await readManifest("slack-app-manifest.socket-mode.yaml")

    expect(socketMode).toEqual({
      ...webhook,
      oauth_config: { scopes: webhook.oauth_config.scopes },
      settings: {
        ...webhook.settings,
        event_subscriptions: { user_events: webhook.settings.event_subscriptions.user_events },
        socket_mode_enabled: true,
      },
    })
  })
})
