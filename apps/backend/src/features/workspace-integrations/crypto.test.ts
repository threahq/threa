import { createCipheriv, createHmac, randomBytes } from "crypto"
import { describe, expect, test } from "bun:test"
import { WorkspaceIntegrationProviders, type WorkspaceIntegrationProvider } from "@threahq/types"
import {
  createGithubInstallState,
  createLinearInstallState,
  decryptJson,
  encryptJson,
  verifyGithubInstallState,
  verifyLinearInstallState,
} from "./crypto"

describe("workspace integration crypto helpers", () => {
  test("encrypts and decrypts JSON payloads", () => {
    const secret = "workspace-integration-secret"
    const payload = { installationId: 42, accessToken: "token_123", tokenExpiresAt: "2026-04-07T10:00:00.000Z" }

    const encrypted = encryptJson(secret, payload, {
      workspaceId: "ws_123",
      provider: WorkspaceIntegrationProviders.GITHUB,
    })
    expect(
      decryptJson<typeof payload>(secret, encrypted, {
        workspaceId: "ws_123",
        provider: WorkspaceIntegrationProviders.GITHUB,
      })
    ).toEqual(payload)
  })

  test("rejects decrypting with the wrong workspace context", () => {
    const secret = "workspace-integration-secret"
    const payload = { installationId: 42, accessToken: "token_123", tokenExpiresAt: "2026-04-07T10:00:00.000Z" }
    const encrypted = encryptJson(secret, payload, {
      workspaceId: "ws_123",
      provider: WorkspaceIntegrationProviders.GITHUB,
    })

    expect(() =>
      decryptJson<typeof payload>(secret, encrypted, {
        workspaceId: "ws_456",
        provider: WorkspaceIntegrationProviders.GITHUB,
      })
    ).toThrow()
  })

  test("rejects decrypting with the wrong provider context", () => {
    const secret = "workspace-integration-secret"
    const payload = { installationId: 42, accessToken: "token_123", tokenExpiresAt: "2026-04-07T10:00:00.000Z" }
    const encrypted = encryptJson(secret, payload, {
      workspaceId: "ws_123",
      provider: WorkspaceIntegrationProviders.GITHUB,
    })

    expect(() =>
      decryptJson<typeof payload>(secret, encrypted, {
        workspaceId: "ws_123",
        provider: "linear" as WorkspaceIntegrationProvider,
      })
    ).toThrow()
  })

  test("rejects legacy payloads without workspace context binding", () => {
    const secret = "workspace-integration-secret"
    const payload = { installationId: 42, accessToken: "token_123", tokenExpiresAt: "2026-04-07T10:00:00.000Z" }
    const encrypted = createLegacyEncryptedPayload(secret, payload)

    expect(() =>
      decryptJson<typeof payload>(secret, encrypted, {
        workspaceId: "ws_123",
        provider: WorkspaceIntegrationProviders.GITHUB,
      })
    ).toThrow("Invalid sealed JSON payload")
  })

  test("decrypts credentials encrypted before sealing moved to backend-common", () => {
    const encryptedBeforeMove = {
      v: 2,
      iv: "GehKN_QFfyOrAPlo",
      tag: "qVYwExTdYwvmMnrlyudxFQ",
      ciphertext:
        "eu8zRzTFV1fe6YbYs39EhKWfXgRnzT42xuReaBHflWsoYaz-29R1FO1-LgFJKmJNjgk7UBdo5Mxk7HtgBeQLpEYEYwWk-ACIucRX0m0nnn_U29Qunj79FqlUBJeTKR8Ewrxlfx8V4Q",
    }
    expect(
      decryptJson("synthetic-fixture-secret", encryptedBeforeMove, {
        workspaceId: "ws_synthetic",
        provider: WorkspaceIntegrationProviders.GITHUB,
      })
    ).toEqual({ installationId: 7, accessToken: "synthetic-access-token", tokenExpiresAt: "2026-12-06T10:00:00.000Z" })
  })

  const claims = { workspaceId: "ws_123", userId: "usr_alice" }

  test("signs and verifies GitHub installation state, carrying the initiating user", () => {
    const secret = "workspace-integration-secret"
    const now = Date.UTC(2026, 3, 7, 12, 0, 0)
    const state = createGithubInstallState(secret, claims, now)

    expect(verifyGithubInstallState(secret, state, now + 1_000)).toEqual(claims)
  })

  test("mints a distinct state per call for the same user and instant", () => {
    const now = Date.UTC(2026, 3, 7, 12, 0, 0)
    expect(createGithubInstallState("s", claims, now)).not.toBe(createGithubInstallState("s", claims, now))
  })

  test("rejects a state whose user was swapped for another", () => {
    const secret = "workspace-integration-secret"
    const now = Date.UTC(2026, 3, 7, 12, 0, 0)
    const parts = createGithubInstallState(secret, claims, now).split(".")
    parts[1] = "usr_mallory"

    expect(() => verifyGithubInstallState(secret, parts.join("."), now + 1_000)).toThrow(
      "Invalid GitHub install state signature"
    )
  })

  test("rejects a state minted before the user binding", () => {
    const secret = "workspace-integration-secret"
    const now = Date.UTC(2026, 3, 7, 12, 0, 0)
    const payload = `ws_123.${now}`
    const signature = createHmac("sha256", secret).update(`github-install-state:${payload}`).digest("hex")

    expect(() => verifyGithubInstallState(secret, `${payload}.${signature}`, now + 1_000)).toThrow(
      "Malformed GitHub install state"
    )
  })

  test("rejects expired GitHub installation state", () => {
    const secret = "workspace-integration-secret"
    const now = Date.UTC(2026, 3, 7, 12, 0, 0)
    const state = createGithubInstallState(secret, claims, now)

    expect(() => verifyGithubInstallState(secret, state, now + 10 * 60 * 1000 + 1)).toThrow(
      "GitHub install state has expired"
    )
  })

  test("signs and verifies Linear installation state", () => {
    const secret = "workspace-integration-secret"
    const now = Date.UTC(2026, 3, 7, 12, 0, 0)
    const state = createLinearInstallState(secret, claims, now)

    expect(verifyLinearInstallState(secret, state, now + 1_000)).toEqual(claims)
  })

  test("rejects a Linear state replayed against the GitHub verifier (cross-provider replay)", () => {
    const secret = "workspace-integration-secret"
    const now = Date.UTC(2026, 3, 7, 12, 0, 0)
    const linearState = createLinearInstallState(secret, claims, now)

    expect(() => verifyGithubInstallState(secret, linearState, now + 1_000)).toThrow(
      "Invalid GitHub install state signature"
    )
  })
})

function createLegacyEncryptedPayload(secret: string, value: unknown) {
  const iv = randomBytes(12)
  const key = createHmac("sha256", secret).update("workspace-integration-credentials:v1").digest()
  const cipher = createCipheriv("aes-256-gcm", key, iv)
  const plaintext = Buffer.from(JSON.stringify(value), "utf8")
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()])
  const tag = cipher.getAuthTag()

  return {
    v: 1,
    iv: iv.toString("base64url"),
    tag: tag.toString("base64url"),
    ciphertext: ciphertext.toString("base64url"),
  }
}
