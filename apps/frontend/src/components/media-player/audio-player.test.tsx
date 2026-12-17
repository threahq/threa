import { describe, it, expect, vi, beforeEach, afterEach, type MockInstance } from "vitest"
import { act, render, screen, within, fireEvent, waitFor } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { MemoryRouter } from "react-router-dom"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import type { AttachmentSummary, StreamBootstrap } from "@threahq/types"
import { MediaGalleryProvider } from "@/contexts"
import { attachmentContentUrl } from "@/api"
import { AttachmentList } from "@/components/timeline/attachment-list"
import { useCacheOnlyQuery } from "@/hooks/use-cache-only-query"
import { streamKeys } from "@/hooks/use-streams"
import { clearAllDecrypted } from "@/lib/crypto/decrypted-cache"
import { registerWorkspaceSocketHandlers } from "@/sync/workspace-sync"
import { AudioPlayer } from "./audio-player"
import { AudioScope, audioSession } from "./audio-session"

const WS = "ws_1"
const STREAM = "stream_1"
const PEAKS = Array.from({ length: 200 }, (_, i) => (i * 37) % 256)
const WAVEFORM = btoa(String.fromCharCode(...PEAKS))

function audioAttachment(overrides: Partial<AttachmentSummary> = {}): AttachmentSummary {
  return {
    id: "att_voice",
    filename: "voice.m4a",
    mimeType: "audio/mp4",
    sizeBytes: 2048,
    audio: { status: "completed", durationMs: 83_000, waveform: WAVEFORM },
    ...overrides,
  }
}

const paused = new WeakMap<HTMLMediaElement, boolean>()
let playSpy: MockInstance<HTMLMediaElement["play"]>

beforeEach(() => {
  vi.restoreAllMocks()
  localStorage.removeItem("threa:media-player:preferences")
  vi.spyOn(HTMLMediaElement.prototype, "paused", "get").mockImplementation(function (this: HTMLMediaElement) {
    return paused.get(this) ?? true
  })
  playSpy = vi.spyOn(HTMLMediaElement.prototype, "play").mockImplementation(function (this: HTMLMediaElement) {
    paused.set(this, false)
    this.dispatchEvent(new Event("play"))
    return Promise.resolve()
  })
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(function (this: HTMLMediaElement) {
    if (paused.get(this) === false) {
      paused.set(this, true)
      this.dispatchEvent(new Event("pause"))
    }
  })
  vi.spyOn(HTMLMediaElement.prototype, "load").mockImplementation(() => {})
})

afterEach(() => {
  act(() => {
    audioSession.stop()
    audioSession.setPlaybackRate(1)
  })
})

function Providers({ children }: { children: React.ReactNode }) {
  return (
    <MemoryRouter>
      <MediaGalleryProvider>{children}</MediaGalleryProvider>
    </MemoryRouter>
  )
}

function renderCards(attachments: AttachmentSummary[]) {
  return render(
    <AudioScope scope={STREAM}>
      <AttachmentList attachments={attachments} workspaceId={WS} />
    </AudioScope>,
    { wrapper: Providers }
  )
}

function card(filename: string): HTMLElement {
  const el = screen.getByText(filename).closest<HTMLElement>("[data-audio-player]")
  if (!el) throw new Error(`no audio card for ${filename}`)
  return el
}

function trackShape(el: HTMLElement) {
  const root = el.querySelector<HTMLElement>("[data-waveform]")
  return { track: root?.dataset.waveform, bars: el.querySelectorAll("[data-waveform-bar]").length }
}

const playLabel = (filename: string) =>
  within(card(filename))
    .getByRole("button", { name: /^(Play|Pause)$/ })
    .getAttribute("aria-label")

const sessionTrack = () => audioSession.getState().track

describe("AudioPlayer card", () => {
  it("keeps play disabled while the file is still processing", () => {
    renderCards([audioAttachment({ audio: { status: "processing" } })])

    expect(within(card("voice.m4a")).getByRole("button", { name: "Play" })).toBeDisabled()
  })

  it("plays the processed variant once processing completed, inside the view's scope", async () => {
    const user = userEvent.setup()
    renderCards([audioAttachment()])

    await user.click(within(card("voice.m4a")).getByRole("button", { name: "Play" }))

    expect(sessionTrack()).toEqual({
      key: "att_voice",
      scope: expect.stringContaining(STREAM),
      src: attachmentContentUrl(WS, "att_voice", { variant: "processed" }),
      title: "voice.m4a",
    })
    expect(within(card("voice.m4a")).getByRole("button", { name: "Pause" })).toBeInTheDocument()
  })

  it("plays the original bytes when processing was skipped, failed, or never ran", async () => {
    const user = userEvent.setup()
    renderCards([
      audioAttachment({ id: "att_skipped", filename: "skipped.mp3", audio: { status: "skipped" } }),
      audioAttachment({ id: "att_failed", filename: "failed.wav", audio: { status: "failed" } }),
      audioAttachment({ id: "att_old", filename: "old.ogg", mimeType: "application/octet-stream", audio: undefined }),
    ])

    const played: Array<string | undefined> = []
    for (const filename of ["skipped.mp3", "failed.wav", "old.ogg"]) {
      await user.click(within(card(filename)).getByRole("button", { name: "Play" }))
      played.push(sessionTrack()?.src)
    }

    expect(played).toEqual([
      attachmentContentUrl(WS, "att_skipped", { variant: "raw" }),
      attachmentContentUrl(WS, "att_failed", { variant: "raw" }),
      attachmentContentUrl(WS, "att_old", { variant: "raw" }),
    ])
  })

  it("stops the first card when a second one starts", async () => {
    const user = userEvent.setup()
    renderCards([
      audioAttachment({ id: "att_a", filename: "a.m4a" }),
      audioAttachment({ id: "att_b", filename: "b.m4a" }),
    ])

    await user.click(within(card("a.m4a")).getByRole("button", { name: "Play" }))
    await user.click(within(card("b.m4a")).getByRole("button", { name: "Play" }))

    expect({ key: sessionTrack()?.key, a: playLabel("a.m4a"), b: playLabel("b.m4a") }).toEqual({
      key: "att_b",
      a: "Play",
      b: "Pause",
    })
  })

  it("pauses when other media on the page starts playing", async () => {
    const user = userEvent.setup()
    renderCards([audioAttachment()])
    await user.click(within(card("voice.m4a")).getByRole("button", { name: "Play" }))

    const video = document.createElement("video")
    document.body.appendChild(video)
    act(() => void video.play())

    expect(within(card("voice.m4a")).getByRole("button", { name: "Play" })).toBeInTheDocument()
    video.remove()
  })

  it("leaves a call's live media alone: starting a track doesn't pause it, and it doesn't pause the track", async () => {
    const user = userEvent.setup()
    renderCards([audioAttachment()])
    const live = document.createElement("audio")
    Object.defineProperty(live, "srcObject", { value: {} })
    const video = document.createElement("video")
    document.body.append(live, video)
    act(() => {
      void live.play()
      void video.play()
    })

    await user.click(within(card("voice.m4a")).getByRole("button", { name: "Play" }))
    const afterStart = { live: live.paused, video: video.paused }
    act(() => void live.dispatchEvent(new Event("play")))

    expect({ afterStart, play: playLabel("voice.m4a") }).toEqual({
      afterStart: { live: false, video: true },
      play: "Pause",
    })
    live.remove()
    video.remove()
  })

  it("should start a string source synchronously within the play click when it needs no resolving", async () => {
    let inClick = false
    const playedInClick: boolean[] = []
    const play = playSpy.getMockImplementation()!
    playSpy.mockImplementation(function (this: HTMLMediaElement) {
      playedInClick.push(inClick)
      return play.call(this)
    })
    render(
      <AudioScope scope={STREAM}>
        <AudioPlayer trackKey="att_a" filename="a.m4a" sizeBytes={1} resolveSrc={() => "/a"} onDownload={vi.fn()} />
      </AudioScope>,
      { wrapper: Providers }
    )

    inClick = true
    fireEvent.click(within(card("a.m4a")).getByRole("button", { name: "Play" }))
    inClick = false
    await waitFor(() => expect(playSpy).toHaveBeenCalled())

    expect(playedInClick).toEqual([true])
  })

  it("drops a source that resolves after another card started or its view closed", async () => {
    const user = userEvent.setup()
    const revoked = vi.fn()
    vi.stubGlobal("URL", Object.assign(URL, { revokeObjectURL: revoked }))
    const slow: Array<(src: string) => void> = []
    const resolveSlow = () => new Promise<string>((resolve) => slow.push(resolve))
    const { unmount } = render(
      <AudioScope scope={STREAM}>
        <AudioPlayer
          trackKey="att_slow"
          filename="slow.m4a"
          sizeBytes={1}
          resolveSrc={resolveSlow}
          onDownload={vi.fn()}
        />
        <AudioPlayer trackKey="att_b" filename="b.m4a" sizeBytes={1} resolveSrc={() => "/b"} onDownload={vi.fn()} />
      </AudioScope>,
      { wrapper: Providers }
    )

    await user.click(within(card("slow.m4a")).getByRole("button", { name: "Play" }))
    await user.click(within(card("b.m4a")).getByRole("button", { name: "Play" }))
    await act(async () => slow[0]("blob:overtaken"))
    const afterOvertaken = sessionTrack()?.key

    await user.click(within(card("slow.m4a")).getByRole("button", { name: "Play" }))
    unmount()
    await act(async () => slow[1]("blob:closed"))

    expect({ afterOvertaken, afterClosed: sessionTrack(), revoked: revoked.mock.calls.flat() }).toEqual({
      afterOvertaken: "att_b",
      afterClosed: null,
      revoked: ["blob:overtaken", "blob:closed"],
    })
    vi.unstubAllGlobals()
  })

  it("ends decrypted audio when the E2EE session locks: a playing track, and a decrypt still in flight", async () => {
    const user = userEvent.setup()
    const revoked = vi.fn()
    vi.stubGlobal("URL", Object.assign(URL, { revokeObjectURL: revoked }))
    const slow: Array<(src: string) => void> = []
    const resolveSlow = () => new Promise<string>((resolve) => slow.push(resolve))
    render(
      <AudioScope scope={STREAM}>
        <AudioPlayer
          trackKey="att_e2e"
          filename="e2e.m4a"
          sizeBytes={1}
          resolveSrc={resolveSlow}
          onDownload={vi.fn()}
        />
        <AudioPlayer trackKey="att_b" filename="b.m4a" sizeBytes={1} resolveSrc={() => "/b"} onDownload={vi.fn()} />
      </AudioScope>,
      { wrapper: Providers }
    )

    await user.click(within(card("e2e.m4a")).getByRole("button", { name: "Play" }))
    await act(async () => slow[0]("blob:playing"))
    const beforeLock = sessionTrack()?.key
    act(() => clearAllDecrypted())
    const afterLock = sessionTrack()

    await user.click(within(card("e2e.m4a")).getByRole("button", { name: "Play" }))
    act(() => clearAllDecrypted())
    await act(async () => slow[1]("blob:late"))
    const afterLateDecrypt = sessionTrack()

    await user.click(within(card("b.m4a")).getByRole("button", { name: "Play" }))
    act(() => clearAllDecrypted())

    expect({
      beforeLock,
      afterLock,
      afterLateDecrypt,
      plainTrackAfterLock: sessionTrack()?.key,
      revoked: revoked.mock.calls.flat(),
    }).toEqual({
      beforeLock: "att_e2e",
      afterLock: null,
      afterLateDecrypt: null,
      plainTrackAfterLock: "att_b",
      revoked: ["blob:playing", "blob:late"],
    })
    vi.unstubAllGlobals()
  })

  it("keeps playing when the card unmounts, and stops when its view does", async () => {
    const user = userEvent.setup()
    const { rerender, unmount } = renderCards([audioAttachment()])
    await user.click(within(card("voice.m4a")).getByRole("button", { name: "Play" }))
    const element = playSpy.mock.contexts[0] as HTMLMediaElement

    rerender(
      <AudioScope scope={STREAM}>
        <div />
      </AudioScope>
    )
    const afterRowUnmount = { key: sessionTrack()?.key, paused: element.paused }

    unmount()

    expect({ afterRowUnmount, afterViewUnmount: { key: sessionTrack()?.key, paused: element.paused } }).toEqual({
      afterRowUnmount: { key: "att_voice", paused: false },
      afterViewUnmount: { key: undefined, paused: true },
    })
  })

  it("shows the error state in place when the element can't play the file, and download still works", async () => {
    const user = userEvent.setup()
    renderCards([audioAttachment()])
    await user.click(within(card("voice.m4a")).getByRole("button", { name: "Play" }))
    const element = playSpy.mock.contexts[0] as HTMLMediaElement

    act(() => void element.dispatchEvent(new Event("error")))

    const el = card("voice.m4a")
    expect({
      alert: within(el).getByRole("alert").textContent,
      play: within(el).getByRole("button", { name: "Play" }).hasAttribute("disabled"),
      download: within(el).getByRole("button", { name: "Download voice.m4a" }).hasAttribute("disabled"),
    }).toEqual({ alert: "Can't play this file", play: true, download: false })
  })

  it("seeks with the arrow and End keys on the focused slider", async () => {
    const user = userEvent.setup()
    renderCards([audioAttachment()])
    await user.click(within(card("voice.m4a")).getByRole("button", { name: "Play" }))
    const seeks = trackSeeks(playSpy.mock.contexts[0] as HTMLMediaElement, 83)
    const slider = within(card("voice.m4a")).getByRole("slider", { name: "Seek" })

    fireEvent.keyDown(slider, { key: "ArrowRight" })
    fireEvent.keyDown(slider, { key: "ArrowRight" })
    fireEvent.keyDown(slider, { key: "ArrowLeft" })
    fireEvent.keyDown(slider, { key: "End" })

    expect(seeks.times).toEqual([5, 10, 5, 83])
    seeks.restore()
  })

  it("hands the media controls back on pause, and resumes from where it was paused or seeked to", async () => {
    const user = userEvent.setup()
    renderCards([audioAttachment()])
    await user.click(within(card("voice.m4a")).getByRole("button", { name: "Play" }))
    const element = playSpy.mock.contexts[0] as HTMLMediaElement
    const seeks = trackSeeks(element, 83)
    const slider = () => within(card("voice.m4a")).getByRole("slider", { name: "Seek" })
    fireEvent.keyDown(slider(), { key: "ArrowRight" })
    fireEvent.keyDown(slider(), { key: "ArrowRight" })

    await user.click(within(card("voice.m4a")).getByRole("button", { name: "Pause" }))
    const paused = { loaded: element.hasAttribute("src"), parked: audioSession.getState().parked }
    fireEvent.keyDown(slider(), { key: "ArrowRight" })
    const seekedWhileParked = { loaded: element.hasAttribute("src"), plays: playSpy.mock.calls.length }

    await user.click(within(card("voice.m4a")).getByRole("button", { name: "Play" }))

    expect({
      paused,
      seekedWhileParked,
      resumed: { loaded: element.hasAttribute("src"), at: element.currentTime, plays: playSpy.mock.calls.length },
      label: playLabel("voice.m4a"),
    }).toEqual({
      paused: { loaded: false, parked: { time: 10, duration: 83 } },
      seekedWhileParked: { loaded: false, plays: 1 },
      resumed: { loaded: true, at: 15, plays: 2 },
      label: "Pause",
    })
    seeks.restore()
  })

  it("shows where a resumed track is, not a seek that was still in flight when it paused", async () => {
    const user = userEvent.setup()
    renderCards([audioAttachment()])
    await user.click(within(card("voice.m4a")).getByRole("button", { name: "Play" }))
    const element = playSpy.mock.contexts[0] as HTMLMediaElement
    const seeks = trackSeeks(element, 83)
    Object.defineProperty(element, "seeking", { configurable: true, get: () => true })
    const slider = () => within(card("voice.m4a")).getByRole("slider", { name: "Seek" })
    fireEvent.keyDown(slider(), { key: "ArrowRight" })

    await user.click(within(card("voice.m4a")).getByRole("button", { name: "Pause" }))
    fireEvent.keyDown(slider(), { key: "ArrowRight" })
    fireEvent.keyDown(slider(), { key: "ArrowRight" })
    await user.click(within(card("voice.m4a")).getByRole("button", { name: "Play" }))

    expect(slider().getAttribute("aria-valuenow")).toBe("15")
    delete (element as { seeking?: boolean }).seeking
    seeks.restore()
  })

  it("keeps a track paused in the gallery loaded, and hands the controls back when the gallery closes", async () => {
    const user = userEvent.setup()
    renderCards([audioAttachment()])
    const voiceCard = card("voice.m4a")
    await user.click(within(voiceCard).getByRole("button", { name: "Play" }))
    const element = playSpy.mock.contexts[0] as HTMLMediaElement

    await user.click(within(voiceCard).getByRole("button", { name: "Open voice.m4a" }))
    const gallery = await screen.findByRole("dialog", { name: "voice.m4a" })
    fireEvent.keyDown(gallery, { key: " " })
    const pausedInGallery = { loaded: element.hasAttribute("src"), parked: audioSession.getState().parked }

    fireEvent.keyDown(gallery, { key: "Escape" })
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument())

    expect({
      pausedInGallery,
      closed: { loaded: element.hasAttribute("src"), track: sessionTrack()?.key, label: playLabel("voice.m4a") },
    }).toEqual({
      pausedInGallery: { loaded: true, parked: null },
      closed: { loaded: false, track: "att_voice", label: "Play" },
    })
  })

  it("opens in the gallery, where the same track keeps playing and takes the player keys", async () => {
    const user = userEvent.setup()
    renderCards([
      audioAttachment(),
      audioAttachment({
        id: "att_song",
        filename: "song.wav",
        audio: { status: "completed", durationMs: 60_000, waveform: WAVEFORM, normalized: true },
      }),
    ])
    const voiceCard = card("voice.m4a")
    await user.click(within(voiceCard).getByRole("button", { name: "Play" }))
    const seeks = trackSeeks(playSpy.mock.contexts[0] as HTMLMediaElement, 83)

    await user.click(within(voiceCard).getByRole("button", { name: "Open voice.m4a" }))
    const gallery = await screen.findByRole("dialog", { name: "voice.m4a" })
    const slide = () =>
      within(gallery).getByRole("slider", { name: "Seek" }).closest<HTMLElement>("[data-audio-player]")!
    const opened = {
      playing: within(slide()).getByRole("button", { name: "Pause" }).isConnected,
      plays: playSpy.mock.calls.length,
      download: within(gallery).getByRole("button", { name: "Download" }).isConnected,
    }

    fireEvent.keyDown(gallery, { key: "ArrowRight" })
    fireEvent.keyDown(gallery, { key: " " })
    const afterKeys = {
      seeks: seeks.times,
      slide: within(slide()).getByRole("button", { name: "Play" }).isConnected,
      card: within(voiceCard)
        .getByRole("button", { name: /^(Play|Pause)$/, hidden: true })
        .getAttribute("aria-label"),
      showing: screen.getByRole("dialog").textContent?.includes("voice.m4a"),
    }

    fireEvent.keyDown(gallery, { key: "ArrowDown" })
    const next = await screen.findByRole("dialog", { name: "song.wav" })

    expect({
      opened,
      afterKeys,
      nextDownload: within(next).getByRole("button", { name: "Download audio" }).isConnected,
      track: sessionTrack()?.key,
    }).toEqual({
      opened: { playing: true, plays: 1, download: true },
      afterKeys: { seeks: [5], slide: true, card: "Play", showing: true },
      nextDownload: true,
      track: "att_voice",
    })
    seeks.restore()
  })
})

function trackSeeks(element: HTMLMediaElement, duration: number) {
  const times: number[] = []
  Object.defineProperty(element, "duration", { configurable: true, get: () => duration })
  Object.defineProperty(element, "currentTime", {
    configurable: true,
    get: () => times.at(-1) ?? 0,
    set: (t: number) => void times.push(t),
  })
  act(() => void element.dispatchEvent(new Event("durationchange")))
  return {
    times,
    restore() {
      delete (element as { duration?: number }).duration
      delete (element as { currentTime?: number }).currentTime
    },
  }
}

function BootstrapAttachments() {
  const data = useCacheOnlyQuery<StreamBootstrap>(streamKeys.bootstrap(WS, STREAM))
  const payload = data?.events[0]?.payload as { attachments?: AttachmentSummary[] } | undefined
  return <AttachmentList attachments={payload?.attachments ?? []} workspaceId={WS} />
}

describe("attachment:audio_processed", () => {
  it("turns a rendered pending card playable with its waveform", async () => {
    const queryClient = new QueryClient()
    queryClient.setQueryData(streamKeys.bootstrap(WS, STREAM), {
      events: [
        {
          id: "evt_1",
          streamId: STREAM,
          eventType: "message_created",
          payload: { messageId: "msg_1", attachments: [audioAttachment({ audio: { status: "pending" } })] },
        },
      ],
    } as unknown as StreamBootstrap)
    const handlers = new Map<string, (payload: unknown) => unknown>()
    const dispose = registerWorkspaceSocketHandlers(
      {
        on: (event: string, handler: (payload: unknown) => unknown) => void handlers.set(event, handler),
        off: (event: string) => void handlers.delete(event),
      },
      WS,
      queryClient,
      {
        getCurrentStreamId: () => STREAM,
        getCurrentUser: () => null,
        subscribeStream: vi.fn(),
        refreshWorkspace: vi.fn(),
      }
    )
    render(
      <QueryClientProvider client={queryClient}>
        <BootstrapAttachments />
      </QueryClientProvider>,
      { wrapper: Providers }
    )
    const before = {
      ...trackShape(card("voice.m4a")),
      disabled: within(card("voice.m4a")).getByRole("button", { name: "Play" }).hasAttribute("disabled"),
    }

    await act(async () => {
      await handlers.get("attachment:audio_processed")?.({
        workspaceId: WS,
        attachmentId: "att_voice",
        streamId: STREAM,
        messageId: "msg_1",
        audio: { status: "completed", durationMs: 83_000, waveform: WAVEFORM },
      })
    })

    await waitFor(() =>
      expect({
        before,
        after: {
          ...trackShape(card("voice.m4a")),
          disabled: within(card("voice.m4a")).getByRole("button", { name: "Play" }).hasAttribute("disabled"),
        },
      }).toEqual({
        before: { track: "plain", bars: 0, disabled: true },
        after: { track: "bars", bars: 128, disabled: false },
      })
    )
    dispose()
  })
})
