import { describe, expect, test } from "bun:test"
import { SLACK_USER_SCOPES } from "../src/oauth/service"

describe("Slack app manifest", () => {
  test("asks for exactly the user scopes the install requests, and no bot", async () => {
    const manifest = Bun.YAML.parse(await Bun.file(new URL("../slack-app-manifest.yaml", import.meta.url)).text()) as {
      oauth_config: { scopes: Record<string, string[]> }
      features?: unknown
    }

    expect({ scopes: manifest.oauth_config.scopes, features: manifest.features }).toEqual({
      scopes: { user: [...SLACK_USER_SCOPES] },
      features: undefined,
    })
  })
})
