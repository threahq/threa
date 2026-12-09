import { requireCfCreds, makeLiveCf, cfFetch, type CfCreds } from "./cf-env"

async function probeTeardown(creds: CfCreds, sessionId: string) {
  const results: Record<string, unknown> = {}
  results.delete = await cfFetch(creds, "DELETE", `/sessions/${encodeURIComponent(sessionId)}`).catch((e) => ({
    error: String(e),
  }))
  results.tracksCloseForce = await cfFetch(creds, "PUT", `/sessions/${encodeURIComponent(sessionId)}/tracks/close`, {
    tracks: [],
    force: true,
  }).catch((e) => ({ error: String(e) }))
  return results
}

async function main() {
  const creds = requireCfCreds()
  const cf = makeLiveCf(creds)

  console.log("CF-1 session lifecycle — live probe\n")

  const created = await cf.createSession()
  console.log("createSession →", { sessionId: created.sessionId, hasOffer: !!created.sessionDescription })

  const teardown = await probeTeardown(creds, created.sessionId)
  console.log("teardown probes →", JSON.stringify(teardown, null, 2))

  const afterTeardown = await cfFetch(creds, "PUT", `/sessions/${encodeURIComponent(created.sessionId)}/renegotiate`, {
    sessionDescription: { type: "answer", sdp: "v=0\r\n" },
  }).catch((e) => ({ status: -1, json: String(e) }))
  console.log("post-teardown renegotiate →", JSON.stringify(afterTeardown))

  const unknownSession = await cfFetch(creds, "PUT", `/sessions/does-not-exist/renegotiate`, {
    sessionDescription: { type: "answer", sdp: "v=0\r\n" },
  }).catch((e) => ({ status: -1, json: String(e) }))
  const badAuth = await cfFetch({ ...creds, appSecret: "invalid-secret" }, "POST", `/sessions/new`, {}).catch((e) => ({
    status: -1,
    json: String(e),
  }))
  console.log("unknown-session status →", JSON.stringify(unknownSession))
  console.log("bad-auth status →", JSON.stringify(badAuth))

  console.log(
    "\nQ1/Q7 evidence captured above. Record the inactivity-timeout duration by leaving a\n" +
      "created-but-untorn session idle and re-polling it on an interval (operator step)."
  )
}

if (import.meta.main) main()
