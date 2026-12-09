import { requireCfCreds, makeLiveCf, cfFetch } from "./cf-env"

const MINIMAL_OFFER =
  "v=0\r\no=- 0 0 IN IP4 127.0.0.1\r\ns=-\r\nt=0 0\r\n" +
  "m=video 9 UDP/TLS/RTP/SAVPF 96\r\nc=IN IP4 0.0.0.0\r\na=mid:0\r\na=sendonly\r\na=rtpmap:96 VP8/90000\r\n"

async function main() {
  const creds = requireCfCreds()
  const cf = makeLiveCf(creds)
  console.log("CF-4 simulcast/layer probe — live\n")

  const session = await cf.createSession()
  const sid = session.sessionId
  console.log("session →", sid)

  const variants: Array<{ label: string; body: unknown }> = [
    {
      label: "baseline single-encoding local track",
      body: {
        sessionDescription: { type: "offer", sdp: MINIMAL_OFFER },
        tracks: [{ location: "local", mid: "0", trackName: "probe-video" }],
      },
    },
    {
      label: "local track with simulcast encodings[]",
      body: {
        sessionDescription: { type: "offer", sdp: MINIMAL_OFFER },
        tracks: [
          {
            location: "local",
            mid: "0",
            trackName: "probe-video-sim",
            simulcast: { encodings: [{ rid: "f" }, { rid: "h" }, { rid: "q" }] },
          },
        ],
      },
    },
    {
      label: "documented optional flags (bidirectionalMediaStream / autoDiscover)",
      body: {
        sessionDescription: { type: "offer", sdp: MINIMAL_OFFER },
        bidirectionalMediaStream: true,
        autoDiscover: true,
        tracks: [{ location: "local", mid: "0", trackName: "probe-video-flags" }],
      },
    },
  ]

  for (const v of variants) {
    const res = await cfFetch(creds, "POST", `/sessions/${encodeURIComponent(sid)}/tracks/new`, v.body).catch((e) => ({
      status: -1,
      json: String(e),
    }))
    console.log(`\n[${v.label}] → status ${res.status}\n${JSON.stringify(res.json, null, 2)}`)
  }

  console.log(
    "\nRecord which variant CF accepted (2xx, no per-track errorCode) and the exact\n" +
      "echoed fields into CLOUDFLARE_API.md Q4/Q5. cf-2 confirms with real browser SDP."
  )
}

if (import.meta.main) main()
