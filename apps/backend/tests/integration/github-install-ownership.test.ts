import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, spyOn, test, type Mock } from "bun:test"
import { generateKeyPairSync } from "crypto"
import { Pool } from "pg"
import { addTestMember, setupTestDatabase, withTransaction } from "./setup"
import { WorkspaceIntegrationService } from "../../src/features/workspace-integrations"
import { createGithubInstallState } from "../../src/features/workspace-integrations/crypto"
import { WorkspaceRepository } from "../../src/features/workspaces"
import { workspaceId as makeWorkspaceId } from "../../src/lib/id"

const SECRET = "test-workspace-integration-secret"
const VISIBLE_INSTALLATION = 4242
const SOMEONE_ELSES_INSTALLATION = 9999
const EXPIRED_CODE = "code_expired"
const CODE_FOR_ROTATED_SECRET = "code_rotated_secret"

function githubFetch(): Mock<typeof fetch> {
  return spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input.toString())
    const method = (input instanceof Request ? input.method : init?.method) ?? "GET"
    const json = (body: unknown) => {
      const response = new Response(JSON.stringify(body), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      })
      return Object.defineProperty(response, "url", { value: url.toString() })
    }
    const route = `${method} ${url.origin}${url.pathname}`

    if (route === "POST https://github.com/login/oauth/access_token") {
      const body = String(input instanceof Request ? await input.text() : init?.body)
      if (body.includes(EXPIRED_CODE)) {
        return json({ error: "bad_verification_code", error_description: "The code passed is incorrect or expired." })
      }
      if (body.includes(CODE_FOR_ROTATED_SECRET)) {
        return json({
          error: "incorrect_client_credentials",
          error_description: "The client_id and/or client_secret passed are incorrect.",
        })
      }
      return json({ access_token: "ghu_installer", token_type: "bearer", scope: "" })
    }
    if (route === "GET https://api.github.com/user/installations") {
      return json({ total_count: 1, installations: [{ id: VISIBLE_INSTALLATION }] })
    }
    if (route === `GET https://api.github.com/app/installations/${VISIBLE_INSTALLATION}`) {
      return json({
        id: VISIBLE_INSTALLATION,
        account: { login: "acme", type: "Organization" },
        target_type: "Organization",
        repository_selection: "all",
        html_url: `https://github.com/organizations/acme/settings/installations/${VISIBLE_INSTALLATION}`,
        permissions: { contents: "read" },
      })
    }
    if (route === `POST https://api.github.com/app/installations/${VISIBLE_INSTALLATION}/access_tokens`) {
      return json({
        token: "ghs_installation",
        expires_at: new Date(Date.now() + 3_600_000).toISOString(),
        permissions: { contents: "read" },
      })
    }
    if (route === "GET https://api.github.com/installation/repositories") {
      return json({ total_count: 0, repositories: [] })
    }
    throw new Error(`Unexpected GitHub call: ${route}`)
  }) as unknown as Mock<typeof fetch>
}

describe("GitHub install callback: the installation must be one the installer can see", () => {
  let pool: Pool
  let service: WorkspaceIntegrationService
  let ws: string
  const admin = { workosId: "", id: "" }
  let fetchSpy: Mock<typeof fetch>

  beforeAll(async () => {
    pool = await setupTestDatabase()
    const { privateKey } = generateKeyPairSync("rsa", {
      modulusLength: 2048,
      privateKeyEncoding: { type: "pkcs1", format: "pem" },
      publicKeyEncoding: { type: "spki", format: "pem" },
    })
    service = new WorkspaceIntegrationService({
      pool,
      github: {
        enabled: true,
        appId: "12345",
        appSlug: "threa-test",
        privateKey,
        integrationSecret: SECRET,
        oauth: { clientId: "Iv1.test", clientSecret: "test-client-secret" },
      },
      linear: { enabled: false, clientId: "", clientSecret: "", redirectUri: "", integrationSecret: SECRET },
    })
  })

  afterAll(async () => {
    await pool.end()
  })

  beforeEach(async () => {
    ws = makeWorkspaceId()
    admin.workosId = `workos_gh_${ws.slice(-10)}`
    await withTransaction(pool, async (client) => {
      await WorkspaceRepository.insert(client, {
        id: ws,
        name: "GitHub ownership",
        slug: `gh-${ws.slice(-8)}`,
        createdBy: admin.workosId,
      })
      admin.id = (await addTestMember(client, ws, admin.workosId, "admin")).id
    })
    fetchSpy = githubFetch()
  })

  afterEach(() => {
    fetchSpy.mockRestore()
  })

  const install = (installationId: number, code?: string) =>
    service.handleGithubCallback({
      state: createGithubInstallState(SECRET, { workspaceId: ws, userId: admin.id }),
      installationId: String(installationId),
      code,
      workosUserId: admin.workosId,
    })

  const connectedInstallations = async () =>
    (await service.listGithubInstallations(ws)).map((integration) => integration.installationId)

  test("connects an installation the installing GitHub user can see", async () => {
    expect(await install(VISIBLE_INSTALLATION, "code_from_github")).toEqual({ workspaceId: ws })
    expect(await connectedInstallations()).toEqual([String(VISIBLE_INSTALLATION)])
  })

  test("refuses an installation id the installing GitHub user cannot see, and connects nothing", async () => {
    await expect(install(SOMEONE_ELSES_INSTALLATION, "code_from_github")).rejects.toMatchObject({
      status: 403,
      code: "GITHUB_INSTALLATION_NOT_ACCESSIBLE",
    })
    expect(await connectedInstallations()).toEqual([])
  })

  test("tells the installer their authorization code was rejected", async () => {
    await expect(install(VISIBLE_INSTALLATION, EXPIRED_CODE)).rejects.toMatchObject({
      status: 400,
      code: "GITHUB_AUTHORIZATION_INVALID",
    })
    expect(await connectedInstallations()).toEqual([])
  })

  test("a misconfigured client secret surfaces as a server failure, not the installer's fault", async () => {
    const failure = await install(VISIBLE_INSTALLATION, CODE_FOR_ROTATED_SECRET).catch((error) => error)
    expect(failure).toBeInstanceOf(Error)
    expect(failure.code).not.toBe("GITHUB_AUTHORIZATION_INVALID")
    expect(await connectedInstallations()).toEqual([])
  })

  test("refuses a callback that skipped GitHub's user authorization", async () => {
    await expect(install(VISIBLE_INSTALLATION)).rejects.toMatchObject({
      status: 400,
      code: "GITHUB_AUTHORIZATION_REQUIRED",
    })
    expect(await connectedInstallations()).toEqual([])
  })
})
