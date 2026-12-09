import * as net from "net"
import { requireCfCreds, makeLiveCf } from "./cf-env"

async function tcpProbe(
  host: string,
  port: number,
  timeoutMs = 4000
): Promise<{ host: string; port: number; open: boolean; ms: number }> {
  const start = Date.now()
  return new Promise((resolve) => {
    const sock = new net.Socket()
    sock.setTimeout(timeoutMs)
    const done = (open: boolean) => {
      sock.destroy()
      resolve({ host, port, open, ms: Date.now() - start })
    }
    sock.once("connect", () => done(true))
    sock.once("timeout", () => done(false))
    sock.once("error", () => done(false))
    sock.connect(port, host)
  })
}

const MANUAL_MATRIX = `
Manual reachability matrix (no lab machine reproduces these — run on the real network):
  [ ] Corporate / enterprise egress allowing only TLS-443 outbound: call connects via
      CF integrated TURN over 443 (getStats: candidate type 'relay', protocol tls).
  [ ] Symmetric / strict NAT (double-NAT home + carrier CGNAT): outward-to-CF anycast
      connects without our own TURN infra.
  [ ] Network handoff (Wi-Fi → cellular mid-call): ICE restart / session recovery within
      the lease; roster shows reconnecting → connected, no reap.
  [ ] Safari desktop + iOS Safari: single getUserMedia capture, suspended AudioContext
      resume on gesture, no PiP.
  [ ] Packet loss 5–10% (link conditioner): publisher watchdog steps the published layer
      down; per-receiver adaptation holds the call.
`

async function main() {
  console.log("CF-3 reachability — live probe\n")

  const probes = await Promise.all([
    tcpProbe("rtc.live.cloudflare.com", 443),
    tcpProbe("stun.cloudflare.com", 3478),
    tcpProbe("turn.cloudflare.com", 443),
    tcpProbe("turn.cloudflare.com", 3478),
  ])
  for (const p of probes) console.log(`  ${p.open ? "reachable" : "UNREACHABLE"}  ${p.host}:${p.port} (${p.ms}ms)`)

  const creds = requireCfCreds()
  const cf = makeLiveCf(creds)
  try {
    const s = await cf.createSession()
    console.log(`\n  signaling round-trip OK → session ${s.sessionId}`)
  } catch (err) {
    console.log(`\n  signaling round-trip FAILED → ${err instanceof Error ? err.message : String(err)}`)
  }

  console.log(MANUAL_MATRIX)
}

if (import.meta.main) main()
