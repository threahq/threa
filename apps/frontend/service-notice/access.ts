import { createRemoteJWKSet, jwtVerify } from "jose"

export interface NoticeAccessEnv {
  NOTICE_ACCESS_ISSUER?: string
  NOTICE_ACCESS_AUD?: string
}

const keySets = new Map<string, ReturnType<typeof createRemoteJWKSet>>()

export async function verifyNoticeAccess(request: Request, env: NoticeAccessEnv): Promise<boolean> {
  const assertion = request.headers.get("CF-Access-Jwt-Assertion")
  const issuer = env.NOTICE_ACCESS_ISSUER
  const audience = env.NOTICE_ACCESS_AUD
  if (!assertion || !issuer || !audience || !/^https:\/\/[a-z\d-]+\.cloudflareaccess\.com$/.test(issuer)) return false

  let jwks = keySets.get(issuer)
  if (!jwks) {
    jwks = createRemoteJWKSet(new URL("/cdn-cgi/access/certs", issuer))
    keySets.set(issuer, jwks)
  }

  try {
    await jwtVerify(assertion, jwks, { issuer, audience, algorithms: ["RS256"], requiredClaims: ["exp"] })
    return true
  } catch {
    return false
  }
}
