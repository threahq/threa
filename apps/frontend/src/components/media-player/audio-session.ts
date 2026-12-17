import { createContext, createElement, useContext, useEffect, useId, useSyncExternalStore } from "react"
import { registerDecryptedCache } from "@/lib/crypto/decrypted-cache"
import { clampPlaybackRate, loadMediaPreferences, saveMediaPreferences } from "@/stores/media-prefs-store"
import { unloadMedia } from "./release-media"

const SEEK_OFFSET_SECONDS = 10

export interface AudioTrack {
  key: string
  scope: string | null
  src: string
  title: string
}

/** Where a paused track stands once its element is unloaded to hand the system media controls back. */
export interface ParkedPosition {
  time: number
  duration: number
}

interface AudioSessionState {
  track: AudioTrack | null
  parked: ParkedPosition | null
  playbackRate: number
}

let element: HTMLAudioElement | null = null
let state: AudioSessionState | null = null
let pending: Pick<AudioTrack, "key" | "scope"> | null = null
let holds = 0
const listeners = new Set<() => void>()

function getState(): AudioSessionState {
  state ??= { track: null, parked: null, playbackRate: loadMediaPreferences().playbackRate }
  return state
}

function setState(next: Partial<AudioSessionState>) {
  state = { ...getState(), ...next }
  for (const listener of listeners) listener()
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

function mediaSession(): MediaSession | null {
  return typeof navigator !== "undefined" && "mediaSession" in navigator ? navigator.mediaSession : null
}

function isLiveStream(media: HTMLMediaElement): boolean {
  return Boolean(media.srcObject)
}

function getElement(): HTMLAudioElement {
  if (element) return element
  const audio = document.createElement("audio")
  audio.preload = "metadata"
  document.addEventListener(
    "play",
    (e) => {
      const other = e.target
      if (other instanceof HTMLMediaElement && other !== audio && !isLiveStream(other) && !audio.paused) audio.pause()
    },
    true
  )
  const session = mediaSession()
  if (session) {
    audio.addEventListener("play", () => (session.playbackState = "playing"))
    audio.addEventListener("pause", () => (session.playbackState = "paused"))
  }
  audio.addEventListener("pause", () => park(audio))
  element = audio
  return audio
}

function play(audio: HTMLAudioElement) {
  for (const media of document.querySelectorAll<HTMLMediaElement>("audio, video")) {
    if (media !== audio && !media.paused && !isLiveStream(media)) media.pause()
  }
  void audio.play().catch(() => {})
}

function attach(audio: HTMLAudioElement, track: AudioTrack, startAt: number | undefined) {
  const { playbackRate } = loadMediaPreferences()
  audio.src = track.src
  audio.defaultPlaybackRate = playbackRate
  audio.playbackRate = playbackRate
  if (startAt !== undefined) audio.currentTime = startAt
  setState({ track, parked: null, playbackRate })
  bindMediaSession(audio, track)
}

function park(audio: HTMLAudioElement) {
  const { track, parked } = getState()
  if (!track || parked || !audio.paused || holds > 0) return
  const duration = Number.isFinite(audio.duration) ? audio.duration : 0
  setState({ parked: { time: audio.ended ? 0 : audio.currentTime, duration } })
  unloadMedia(audio)
  bindMediaSession(audio, null)
}

function releaseSrc(src: string) {
  if (src.startsWith("blob:")) URL.revokeObjectURL(src)
}

function bindMediaSession(audio: HTMLAudioElement, track: AudioTrack | null) {
  const session = mediaSession()
  if (!session) return
  if (!track) {
    session.metadata = null
    session.playbackState = "none"
    for (const action of ["play", "pause", "seekto", "seekbackward", "seekforward"] as const) {
      session.setActionHandler(action, null)
    }
    return
  }
  if (typeof MediaMetadata !== "undefined") session.metadata = new MediaMetadata({ title: track.title })
  session.setActionHandler("play", () => play(audio))
  session.setActionHandler("pause", () => audio.pause())
  session.setActionHandler("seekto", (details) => {
    if (details.seekTime !== undefined) audio.currentTime = details.seekTime
  })
  session.setActionHandler("seekbackward", (details) => {
    audio.currentTime = Math.max(0, audio.currentTime - (details.seekOffset ?? SEEK_OFFSET_SECONDS))
  })
  session.setActionHandler("seekforward", (details) => {
    audio.currentTime += details.seekOffset ?? SEEK_OFFSET_SECONDS
  })
}

export const audioSession = {
  subscribe,
  getState,

  start(track: AudioTrack, startAt?: number): void {
    pending = null
    const audio = getElement()
    const { track: current, parked } = getState()
    if (current?.key === track.key) {
      if (track.src !== current.src) releaseSrc(track.src)
      if (parked) attach(audio, current, startAt ?? parked.time)
      else if (startAt !== undefined) audio.currentTime = startAt
      play(audio)
      return
    }
    audio.pause()
    attach(audio, track, startAt)
    if (current) releaseSrc(current.src)
    play(audio)
  },

  prepare(track: Omit<AudioTrack, "src">, startAt?: number): (src: string) => void {
    const request = { key: track.key, scope: track.scope }
    pending = request
    return (src) => {
      if (pending !== request) return releaseSrc(src)
      audioSession.start({ ...track, src }, startAt)
    }
  },

  resume(): void {
    const { track, parked } = getState()
    if (!track) return
    pending = null
    const audio = getElement()
    if (parked) attach(audio, track, parked.time)
    play(audio)
  },

  /** Moves a paused track's resume position without loading it, so seeking doesn't reclaim the media controls. */
  seekParked(time: number): void {
    const { parked } = getState()
    if (parked) setState({ parked: { ...parked, time } })
  },

  /**
   * Keeps the loaded track from parking while paused, for a scrub in progress or a gallery acting as a
   * media player. Releasing the last hold parks a track that is still paused.
   */
  hold(): () => void {
    holds += 1
    let released = false
    return () => {
      if (released) return
      released = true
      holds -= 1
      if (element) park(element)
    }
  },

  stop(): void {
    const current = getState().track
    if (!current) return
    const audio = getElement()
    setState({ track: null, parked: null })
    unloadMedia(audio)
    releaseSrc(current.src)
    bindMediaSession(audio, null)
  },

  stopScope(scope: string): void {
    if (pending?.scope === scope) pending = null
    if (getState().track?.scope === scope) audioSession.stop()
  },

  stopUnscoped(key: string): void {
    if (pending?.key === key && pending.scope === null) pending = null
    const current = getState().track
    if (current?.key === key && current.scope === null) audioSession.stop()
  },

  setPlaybackRate(rate: number): void {
    const next = clampPlaybackRate(rate)
    const audio = getElement()
    audio.defaultPlaybackRate = next
    audio.playbackRate = next
    saveMediaPreferences({ ...loadMediaPreferences(), playbackRate: next })
    setState({ playbackRate: next })
  },
}

registerDecryptedCache(() => {
  pending = null
  if (getState().track?.src.startsWith("blob:")) audioSession.stop()
})

export function useAudioSessionElement(key: string): HTMLAudioElement | null {
  const loaded = useSyncExternalStore(
    subscribe,
    () => getState().track?.key === key && !getState().parked,
    () => false
  )
  return loaded ? getElement() : null
}

export function useParkedAudio(key: string): ParkedPosition | null {
  return useSyncExternalStore(
    subscribe,
    () => (getState().track?.key === key ? getState().parked : null),
    () => null
  )
}

export function useAudioPlaybackRate(): number {
  return useSyncExternalStore(
    subscribe,
    () => getState().playbackRate,
    () => getState().playbackRate
  )
}

const AudioScopeContext = createContext<string | null>(null)

export function useAudioScopeId(): string | null {
  return useContext(AudioScopeContext)
}

export function AudioScope({ scope, children }: { scope: string; children: React.ReactNode }) {
  const id = `${useId()}:${scope}`
  useEffect(() => () => audioSession.stopScope(id), [id])
  return createElement(AudioScopeContext.Provider, { value: id }, children)
}
