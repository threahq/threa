export const SILENT_WAV_SAMPLE_RATE = 8000
export const SILENT_WAV_SECONDS = 8

let silentWavDataUri: string | null = null

function getSilentWav(): string {
  if (silentWavDataUri) return silentWavDataUri
  const dataBytes = SILENT_WAV_SECONDS * SILENT_WAV_SAMPLE_RATE
  const bytes = new Uint8Array(44 + dataBytes)
  const view = new DataView(bytes.buffer)
  const ascii = (offset: number, text: string) => {
    for (let i = 0; i < text.length; i += 1) bytes[offset + i] = text.charCodeAt(i)
  }
  ascii(0, "RIFF")
  view.setUint32(4, 36 + dataBytes, true)
  ascii(8, "WAVEfmt ")
  view.setUint32(16, 16, true)
  view.setUint16(20, 1, true)
  view.setUint16(22, 1, true)
  view.setUint32(24, SILENT_WAV_SAMPLE_RATE, true)
  view.setUint32(28, SILENT_WAV_SAMPLE_RATE, true)
  view.setUint16(32, 1, true)
  view.setUint16(34, 8, true)
  ascii(36, "data")
  view.setUint32(40, dataBytes, true)
  bytes.fill(0x80, 44)
  let binary = ""
  for (const byte of bytes) binary += String.fromCharCode(byte)
  silentWavDataUri = `data:audio/wav;base64,${btoa(binary)}`
  return silentWavDataUri
}

const CALL_ACTIONS = ["hangup", "togglemicrophone", "togglecamera"] as const

type CallAction = (typeof CALL_ACTIONS)[number]

export interface MediaSessionLike {
  metadata: unknown
  playbackState: string
  setActionHandler(action: string, handler: (() => void) | null): void
  setMicrophoneActive?(active: boolean): void
  setCameraActive?(active: boolean): void
}

export interface CallMediaSessionHandlers {
  hangup: (() => void) | null
  toggleMicrophone: (() => void) | null
  toggleCamera: (() => void) | null
}

export interface CallMediaSession {
  activate(metadata: { title: string; subtitle: string }): void
  setTitle(title: string): void
  setHandlers(handlers: CallMediaSessionHandlers): void
  setMicrophoneActive(active: boolean): void
  setCameraActive(active: boolean): void
  release(): void
}

export interface CallMediaSessionDeps {
  mediaSession: MediaSessionLike
  createAudioElement(): HTMLAudioElement
  createMetadata(init: { title: string; artist: string }): unknown
}

function defaultDeps(): CallMediaSessionDeps | null {
  if (typeof navigator === "undefined" || typeof document === "undefined") return null
  const mediaSession = (navigator as Navigator & { mediaSession?: MediaSessionLike }).mediaSession
  if (!mediaSession) return null
  const MetadataCtor = (globalThis as { MediaMetadata?: new (init: unknown) => unknown }).MediaMetadata
  return {
    mediaSession,
    createAudioElement: () => document.createElement("audio"),
    createMetadata: (init) => (MetadataCtor ? new MetadataCtor(init) : null),
  }
}

export function createCallMediaSession(deps?: CallMediaSessionDeps): CallMediaSession | null {
  const resolved = deps ?? defaultDeps()
  if (!resolved) return null
  const { mediaSession } = resolved

  let audio: HTMLAudioElement | null = null
  let subtitle = ""

  const writeMetadata = (title: string) => {
    mediaSession.metadata = resolved.createMetadata({ title, artist: subtitle })
  }

  const setAction = (action: CallAction, handler: (() => void) | null) => {
    try {
      mediaSession.setActionHandler(action, handler)
    } catch {}
  }

  return {
    activate({ title, subtitle: sub }) {
      subtitle = sub
      const el = resolved.createAudioElement()
      el.src = getSilentWav()
      el.loop = true
      el.muted = false
      audio = el
      void el.play?.()?.catch(() => {})
      writeMetadata(title)
      mediaSession.playbackState = "playing"
    },
    setTitle(title) {
      writeMetadata(title)
    },
    setHandlers(handlers) {
      setAction("hangup", handlers.hangup)
      setAction("togglemicrophone", handlers.toggleMicrophone)
      setAction("togglecamera", handlers.toggleCamera)
    },
    setMicrophoneActive(active) {
      mediaSession.setMicrophoneActive?.(active)
    },
    setCameraActive(active) {
      mediaSession.setCameraActive?.(active)
    },
    release() {
      audio?.pause?.()
      audio?.remove?.()
      audio = null
      for (const action of CALL_ACTIONS) setAction(action, null)
      mediaSession.metadata = null
      mediaSession.playbackState = "none"
    },
  }
}
