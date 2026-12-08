import { afterEach, describe, expect, mock, spyOn, test } from "bun:test"
import * as mediaTools from "../ffmpeg"
import { grabTile, probeVideoDurationMs } from "./ffmpeg"

const PLAYLIST_DEMUXERS = ["hls", "applehttp", "concat", "dash", "webm_dash_manifest"]
const tools = { ffmpegPath: "ffmpeg", ffprobePath: "ffprobe" } as mediaTools.MediaTools

function captureArgv(stdout: string): string[][] {
  const calls: string[][] = []
  spyOn(mediaTools, "runTool").mockImplementation(async (argv: string[]) => {
    calls.push(argv)
    return { exitCode: 0, stdout, stderrTail: "" }
  })
  return calls
}

function whitelistedDemuxers(argv: string[]): string[] {
  const flag = argv.indexOf("-format_whitelist")
  return flag === -1 ? [] : argv[flag + 1].split(",")
}

describe("storyboard ffmpeg untrusted input", () => {
  afterEach(() => {
    mock.restore()
  })

  test("should keep playlist demuxers out of the format whitelist when probing and grabbing untrusted input", async () => {
    const calls = captureArgv(JSON.stringify({ streams: [{ codec_type: "video" }], format: { duration: "4" } }))

    await probeVideoDurationMs(tools, "https://storage.example/upload")
    await grabTile(tools, {
      inputUrl: "https://storage.example/upload",
      seconds: 1,
      outputPath: "/tmp/tile_000.jpg",
      timeoutMs: 1000,
    })

    expect(
      calls.map((argv) => ({
        whitelisted: whitelistedDemuxers(argv).length > 0,
        playlists: whitelistedDemuxers(argv).filter((format) => PLAYLIST_DEMUXERS.includes(format)),
      }))
    ).toEqual([
      { whitelisted: true, playlists: [] },
      { whitelisted: true, playlists: [] },
    ])
  })
})
