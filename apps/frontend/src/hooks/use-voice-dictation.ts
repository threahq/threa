import { useCallback, useEffect, useRef, useState } from "react"
import { io, type Socket } from "socket.io-client"
import { toast } from "sonner"
import {
  VOICE_PROTOCOL_VERSION,
  type VoiceReplacementAckStatus,
  type VoiceStartAck,
  type VoiceStoppedPayload,
  type VoiceTranscriptDelta,
  type VoiceTranscriptPolished,
  type VoiceTranscriptReplacementV4,
} from "@threahq/types"
import { voiceApi } from "@/api/voice"
import { parseMarkdown } from "@threahq/prosemirror"
import type { JSONContent } from "@threahq/types"
import { getCachedWsConfig } from "@/lib/cached-ws-config"
import { SPEND_DENIAL_COPY } from "@/lib/ai-spend-denial"
import { useDictationCoordinator, isDictationExternalHeld } from "@/contexts"

export type VoiceDictationState = "idle" | "connecting" | "recording" | "stopping" | "error"

export interface DictationChunkRecord {
  raw: string
  rawContentJson?: JSONContent
  polished: string
  polishedContentJson?: JSONContent
  currentlyShowing: "polished" | "raw"
  locked: boolean
}

export interface VoiceDictationDependencies {
  createSocket: typeof io
  createSession: typeof voiceApi.createSession
  abortSession: typeof voiceApi.abortSession
}

const DEFAULT_VOICE_DICTATION_DEPENDENCIES: VoiceDictationDependencies = {
  createSocket: io,
  createSession: voiceApi.createSession,
  abortSession: voiceApi.abortSession,
}

interface UseVoiceDictationOptions {
  workspaceId: string
  dependencies?: VoiceDictationDependencies
  onCommittedText: (text: string, options?: { joinPrevious?: boolean }) => void
  onPolishedChunkInserted?: (args: {
    chunkId: string
    contentJson: JSONContent
    afterChunkId?: string
    joinPrevious?: boolean
  }) => boolean
  onChunkSwap?: (args: { chunkId: string; contentJson: JSONContent }) => boolean
  onChunksReplace?: (args: {
    sources: VoiceTranscriptReplacementV4["sources"]
    resultChunkId: string
    contentJson: JSONContent
  }) => VoiceReplacementAckStatus
  onLockChunk?: (args: { chunkId: string }) => void
  onLockAllChunks?: () => void
  onGetChunkContent?: (chunkId: string) => JSONContent | null
  onGetDraftContext?: () => { before: string; after: string } | null
  language?: string
}

interface UseVoiceDictationResult {
  state: VoiceDictationState
  supported: boolean
  unsupportedReason: string | null
  error: string | null
  interimText: string
  level: number
  elapsedMs: number
  maxDurationMs: number | null
  chunks: ReadonlyMap<string, DictationChunkRecord>
  hasUnlockedChunks: boolean
  showOriginal: boolean
  setShowOriginal: (target: boolean) => void
  noAudioWarning: string | null
  dismissNoAudioWarning: () => void
  dismissError: () => void
  start: () => void
  stop: () => void
  prepareSendAsIs: () => void
  abort: () => void
}

export function friendlyTranscriptionError(code: string | undefined): string {
  switch (code) {
    case "INPUT_ERROR":
      return "Couldn't make out the audio"
    case "UPSTREAM_CLOSED":
      return "Dictation stopped unexpectedly"
    default:
      return "Dictation hit a problem"
  }
}

const FRAME_SAMPLES = 1600
const SAMPLE_RATE_HZ = 16_000
const FRAME_MS = (FRAME_SAMPLES / SAMPLE_RATE_HZ) * 1000
const STOP_ACK_TIMEOUT_MS = 3000
const FORMAT_STOP_ACK_TIMEOUT_MS = 12_000
export const VOICE_CONNECT_TIMEOUT_MS = 10_000

export const NO_AUDIO_INITIAL_WAIT_MS = 2500
export const NO_AUDIO_SILENCE_WAIT_MS = 5000
export const NO_AUDIO_PEAK_THRESHOLD = 0.003

export function shouldWarnNoAudio(args: { elapsedMs: number; silenceMs: number; peakLevel: number }): boolean {
  if (args.peakLevel >= NO_AUDIO_PEAK_THRESHOLD) {
    return args.silenceMs >= NO_AUDIO_SILENCE_WAIT_MS
  }
  return args.elapsedMs >= NO_AUDIO_INITIAL_WAIT_MS
}

export function resetVoiceTakeProtocol(refs: {
  acceptedRevision: { current: number }
  protocolVersion: { current: number }
}): void {
  refs.acceptedRevision.current = 0
  refs.protocolVersion.current = 1
}

export function noAudioWarningMessage(args: { deviceLabel: string | null; everHadSignal: boolean }): string {
  const device = args.deviceLabel && args.deviceLabel.trim().length > 0 ? args.deviceLabel : "your microphone"
  return args.everHadSignal
    ? `Audio from ${device} dropped — check it's still active or switch inputs`
    : `We're not hearing audio from ${device} — try a different input device`
}

function appendTranscriptText(base: string, suffix: string, joinPrevious: boolean): string {
  if (!base || !suffix || joinPrevious || /\s$/u.test(base) || /^\s/u.test(suffix)) return `${base}${suffix}`
  return `${base} ${suffix}`
}

function appendCanonicalContent(base: JSONContent, suffix: JSONContent, joinPrevious: boolean): JSONContent {
  const before = [...(base.content ?? [])]
  const after = [...(suffix.content ?? [])]
  const last = before.at(-1)
  const first = after[0]
  if (last?.type === "paragraph" && first?.type === "paragraph") {
    const left = [...(last.content ?? [])]
    const right = [...(first.content ?? [])]
    const endsWithWhitespace = /\s$/u.test(left.at(-1)?.text ?? "")
    const startsWithWhitespace = /^\s/u.test(right[0]?.text ?? "")
    if (!joinPrevious && left.length && right.length && !endsWithWhitespace && !startsWithWhitespace)
      left.push({ type: "text", text: " " })
    before[before.length - 1] = { ...last, content: [...left, ...right] }
    after.shift()
  }
  return { type: "doc", content: [...before, ...after] }
}

function detectSupport(): { supported: boolean; reason: string | null } {
  if (typeof window === "undefined") return { supported: false, reason: "Voice input is unavailable here" }
  if (!navigator.mediaDevices?.getUserMedia) {
    return { supported: false, reason: "Your browser doesn't support microphone capture" }
  }
  const AudioCtx = window.AudioContext ?? (window as unknown as { webkitAudioContext?: unknown }).webkitAudioContext
  if (!AudioCtx || typeof AudioWorkletNode === "undefined") {
    return { supported: false, reason: "Your browser doesn't support audio processing for dictation" }
  }
  return { supported: true, reason: null }
}

function resolveVoiceUrl(workspaceId: string): string | null {
  const config = getCachedWsConfig(workspaceId)
  if (!config) return null
  const base = import.meta.env.DEV ? config.wsUrl.replace("localhost", window.location.hostname) : config.wsUrl
  const url = new URL(base)
  url.pathname = "/voice"
  return url.toString()
}

const POST_SESSION_LOCK_MS = 8_000

export function useVoiceDictation(options: UseVoiceDictationOptions): UseVoiceDictationResult {
  const {
    workspaceId,
    onCommittedText,
    onPolishedChunkInserted,
    onChunkSwap,
    onChunksReplace,
    onLockChunk,
    onLockAllChunks,
    onGetChunkContent,
    onGetDraftContext,
    language,
    dependencies = DEFAULT_VOICE_DICTATION_DEPENDENCIES,
  } = options
  const [state, setState] = useState<VoiceDictationState>("idle")
  const [error, setError] = useState<string | null>(null)
  const [interimText, setInterimText] = useState("")
  const [level, setLevel] = useState(0)
  const [elapsedMs, setElapsedMs] = useState(0)
  const [maxDurationMs, setMaxDurationMs] = useState<number | null>(null)
  const [chunks, setChunks] = useState<Map<string, DictationChunkRecord>>(() => new Map())
  const [showOriginal, setShowOriginalState] = useState(false)
  const supportRef = useRef(detectSupport())

  const socketRef = useRef<Socket | null>(null)
  const streamRef = useRef<MediaStream | null>(null)
  const audioContextRef = useRef<AudioContext | null>(null)
  const workletRef = useRef<AudioWorkletNode | null>(null)
  const unsentFramesRef = useRef<ArrayBuffer[] | null>(null)
  const backlogMsRef = useRef(0)
  const stopWhenConnectedRef = useRef(false)
  const sessionIdRef = useRef<string | null>(null)
  const protocolVersionRef = useRef(1)
  const acceptedRevisionRef = useRef(0)
  const analyserRef = useRef<AnalyserNode | null>(null)
  const meterRafRef = useRef<number | null>(null)
  const recordingStartRef = useRef(0)
  const smoothedLevelRef = useRef(0)
  const lastSetLevelRef = useRef(0)
  const lastElapsedTickRef = useRef(0)
  const peakLevelInTakeRef = useRef(0)
  const lastSignalAtRef = useRef(0)
  const deviceLabelRef = useRef<string | null>(null)
  const warningShownRef = useRef(false)
  const noAudioDismissedRef = useRef(false)
  const [noAudioWarning, setNoAudioWarning] = useState<string | null>(null)
  const startGenerationRef = useRef(0)
  const onCommittedTextRef = useRef(onCommittedText)
  onCommittedTextRef.current = onCommittedText
  const onPolishedChunkInsertedRef = useRef(onPolishedChunkInserted)
  onPolishedChunkInsertedRef.current = onPolishedChunkInserted
  const onChunkSwapRef = useRef(onChunkSwap)
  onChunkSwapRef.current = onChunkSwap
  const onChunksReplaceRef = useRef(onChunksReplace)
  onChunksReplaceRef.current = onChunksReplace
  const onLockChunkRef = useRef(onLockChunk)
  onLockChunkRef.current = onLockChunk
  const onLockAllChunksRef = useRef(onLockAllChunks)
  onLockAllChunksRef.current = onLockAllChunks
  const onGetChunkContentRef = useRef(onGetChunkContent)
  onGetChunkContentRef.current = onGetChunkContent
  const onGetDraftContextRef = useRef(onGetDraftContext)
  onGetDraftContextRef.current = onGetDraftContext
  const showOriginalRef = useRef(showOriginal)
  showOriginalRef.current = showOriginal
  const chunksRef = useRef(chunks)
  chunksRef.current = chunks
  const lockTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const sessionChunkIdRef = useRef<string | null>(null)
  const latestRawRevisionByChunkRef = useRef(new Map<string, number>())
  const operationStatusesRef = useRef(new Map<string, VoiceReplacementAckStatus>())
  const chunkAliasesRef = useRef(new Map<string, { resultChunkId: string; throughRevision: number }>())
  const unavailableV4ChunksRef = useRef(new Set<string>())

  const resetV4State = useCallback(() => {
    latestRawRevisionByChunkRef.current.clear()
    operationStatusesRef.current.clear()
    chunkAliasesRef.current.clear()
    unavailableV4ChunksRef.current.clear()
  }, [])
  const resolveChunkAlias = useCallback((chunkId: string): string => {
    const seen = new Set<string>()
    let current = chunkId
    while (!seen.has(current)) {
      seen.add(current)
      const alias = chunkAliasesRef.current.get(current)
      if (!alias) break
      current = alias.resultChunkId
    }
    return current
  }, [])

  const coordinator = useDictationCoordinator()
  const stopRef = useRef<() => void>(() => {})
  const coordinatedStop = useCallback(() => stopRef.current(), [])

  const interimRef = useRef("")
  const recoveryChunkSequenceRef = useRef(0)
  const updateInterim = useCallback((text: string) => {
    interimRef.current = text
    setInterimText(text)
  }, [])
  const flushInterim = useCallback((): boolean => {
    const pending = interimRef.current
    if (!pending) {
      updateInterim("")
      return false
    }
    const chunkId = `local_recovery_${++recoveryChunkSequenceRef.current}`
    const inserted = onPolishedChunkInsertedRef.current?.({
      chunkId,
      contentJson: parseMarkdown(pending),
    })
    if (inserted) onLockChunkRef.current?.({ chunkId })
    else onCommittedTextRef.current(pending)
    updateInterim("")
    return true
  }, [updateInterim])

  const teardownAudio = useCallback(() => {
    if (meterRafRef.current !== null) cancelAnimationFrame(meterRafRef.current)
    meterRafRef.current = null
    analyserRef.current?.disconnect()
    analyserRef.current = null
    smoothedLevelRef.current = 0
    lastSetLevelRef.current = 0
    peakLevelInTakeRef.current = 0
    lastSignalAtRef.current = 0
    deviceLabelRef.current = null
    if (warningShownRef.current) {
      warningShownRef.current = false
      setNoAudioWarning(null)
    }
    noAudioDismissedRef.current = false
    setLevel(0)
    setElapsedMs(0)
    workletRef.current?.port.close()
    workletRef.current?.disconnect()
    workletRef.current = null
    streamRef.current?.getTracks().forEach((t) => t.stop())
    streamRef.current = null
    void audioContextRef.current?.close().catch(() => {})
    audioContextRef.current = null
  }, [])

  const runMeter = useCallback(() => {
    const analyser = analyserRef.current
    if (!analyser) return
    const buf = new Uint8Array(analyser.fftSize)
    const tick = () => {
      const node = analyserRef.current
      if (!node) return
      node.getByteTimeDomainData(buf)
      let sumSquares = 0
      for (let i = 0; i < buf.length; i++) {
        const sample = (buf[i] - 128) / 128
        sumSquares += sample * sample
      }
      const rms = Math.sqrt(sumSquares / buf.length)
      const target = Math.min(1, rms * 3)
      const prev = smoothedLevelRef.current
      const next = prev + (target - prev) * (target > prev ? 0.5 : 0.12)
      smoothedLevelRef.current = next
      if (next > peakLevelInTakeRef.current) peakLevelInTakeRef.current = next
      if (Math.abs(next - lastSetLevelRef.current) >= 0.02) {
        lastSetLevelRef.current = next
        setLevel(next)
      }
      const now = performance.now()
      if (next >= NO_AUDIO_PEAK_THRESHOLD) lastSignalAtRef.current = now
      if (now - lastElapsedTickRef.current >= 250) {
        lastElapsedTickRef.current = now
        const elapsed = now - recordingStartRef.current
        setElapsedMs(elapsed)
        const peak = peakLevelInTakeRef.current
        const everHadSignal = peak >= NO_AUDIO_PEAK_THRESHOLD
        const silenceMs = everHadSignal ? now - lastSignalAtRef.current : elapsed
        const shouldWarn = shouldWarnNoAudio({ elapsedMs: elapsed, silenceMs, peakLevel: peak })
        if (shouldWarn && !warningShownRef.current && !noAudioDismissedRef.current) {
          warningShownRef.current = true
          setNoAudioWarning(noAudioWarningMessage({ deviceLabel: deviceLabelRef.current, everHadSignal }))
        } else if (!shouldWarn && (warningShownRef.current || noAudioDismissedRef.current)) {
          warningShownRef.current = false
          noAudioDismissedRef.current = false
          setNoAudioWarning(null)
        }
      }
      meterRafRef.current = requestAnimationFrame(tick)
    }
    meterRafRef.current = requestAnimationFrame(tick)
  }, [])

  const teardown = useCallback(() => {
    startGenerationRef.current++
    teardownAudio()
    unsentFramesRef.current = null
    socketRef.current?.disconnect()
    socketRef.current = null
    sessionIdRef.current = null
    resetV4State()
    setMaxDurationMs(null)
    updateInterim("")
    coordinator.deactivate(coordinatedStop)
  }, [teardownAudio, updateInterim, coordinator, coordinatedStop, resetV4State])

  const lockAllChunks = useCallback(() => {
    if (lockTimerRef.current !== null) {
      clearTimeout(lockTimerRef.current)
      lockTimerRef.current = null
    }
    onLockAllChunksRef.current?.()
    setChunks((prev) => (prev.size === 0 ? prev : new Map()))
    setShowOriginalState(false)
    sessionChunkIdRef.current = null
  }, [])

  const scheduleChunkLock = useCallback(() => {
    if (lockTimerRef.current !== null) return
    lockTimerRef.current = setTimeout(() => {
      lockTimerRef.current = null
      lockAllChunks()
    }, POST_SESSION_LOCK_MS)
  }, [lockAllChunks])

  const fail = useCallback(
    (message: string) => {
      flushInterim()
      setError(message)
      setState("error")
      teardown()
      scheduleChunkLock()
    },
    [flushInterim, teardown, scheduleChunkLock]
  )

  const requestFormatStop = useCallback(
    (socket: Socket) => {
      const recover = () => {
        if (socketRef.current !== socket) return
        flushInterim()
        teardown()
        setState("idle")
        scheduleChunkLock()
      }
      if (protocolVersionRef.current >= 2) {
        const timeoutMs = FORMAT_STOP_ACK_TIMEOUT_MS + backlogMsRef.current
        socket.timeout(timeoutMs).emit("voice:stop", { mode: "format" }, recover)
      } else socket.timeout(STOP_ACK_TIMEOUT_MS).emit("voice:stop", recover)
    },
    [flushInterim, teardown, scheduleChunkLock]
  )

  const start = useCallback(() => {
    if (!supportRef.current.supported) return
    if (state !== "idle" && state !== "error") return
    if (isDictationExternalHeld()) return

    resetVoiceTakeProtocol({ acceptedRevision: acceptedRevisionRef, protocolVersion: protocolVersionRef })
    resetV4State()

    coordinator.activate(coordinatedStop)
    setError(null)
    noAudioDismissedRef.current = false
    updateInterim("")
    lockAllChunks()
    setState("connecting")
    const generation = ++startGenerationRef.current
    unsentFramesRef.current = []
    stopWhenConnectedRef.current = false

    const AudioCtx =
      window.AudioContext ?? (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext
    const audioContext = new AudioCtx()
    audioContextRef.current = audioContext
    void audioContext.resume().catch(() => {})
    audioContext.onstatechange = () => {
      if (audioContext.state === "suspended") {
        audioContext.resume().catch(() => {})
      }
    }

    void (async () => {
      try {
        const voiceUrl = resolveVoiceUrl(workspaceId)
        if (!voiceUrl) {
          fail("Voice isn't ready yet — reconnecting")
          return
        }

        const captureModule = audioContext.audioWorklet.addModule("/worklets/pcm16-processor.js")
        captureModule.catch(() => {})
        const stream = await navigator.mediaDevices.getUserMedia({
          audio: { channelCount: 1, echoCancellation: false, noiseSuppression: false, autoGainControl: false },
        })
        if (generation !== startGenerationRef.current) {
          stream.getTracks().forEach((track) => track.stop())
          return
        }
        streamRef.current = stream
        const track = stream.getAudioTracks()[0]
        deviceLabelRef.current = track?.label || null
        if (track) {
          track.onmute = () => {
            if (noAudioDismissedRef.current) return
            warningShownRef.current = true
            setNoAudioWarning(noAudioWarningMessage({ deviceLabel: deviceLabelRef.current, everHadSignal: true }))
          }
          track.onunmute = () => {
            warningShownRef.current = false
            noAudioDismissedRef.current = false
            setNoAudioWarning(null)
          }
        }

        await captureModule
        if (generation !== startGenerationRef.current) return

        const source = audioContext.createMediaStreamSource(stream)
        const worklet = new AudioWorkletNode(audioContext, "pcm16-processor", {
          processorOptions: { frameSamples: FRAME_SAMPLES, targetSampleRate: SAMPLE_RATE_HZ },
        })
        workletRef.current = worklet
        worklet.port.onmessage = (event: MessageEvent<ArrayBuffer>) => {
          if (unsentFramesRef.current) unsentFramesRef.current.push(event.data)
          else socketRef.current?.emit("voice:audio", event.data)
        }
        const muted = audioContext.createGain()
        muted.gain.value = 0
        source.connect(worklet)
        worklet.connect(muted)
        muted.connect(audioContext.destination)
        const analyser = audioContext.createAnalyser()
        analyser.fftSize = 1024
        analyser.smoothingTimeConstant = 0.4
        source.connect(analyser)
        analyserRef.current = analyser
        if (audioContext.state === "suspended") void audioContext.resume().catch(() => {})

        recordingStartRef.current = performance.now()
        lastElapsedTickRef.current = 0
        peakLevelInTakeRef.current = 0
        lastSignalAtRef.current = recordingStartRef.current
        setElapsedMs(0)
        runMeter()
        setState("recording")

        setTimeout(() => {
          if (generation === startGenerationRef.current && unsentFramesRef.current) fail("Couldn't connect dictation")
        }, VOICE_CONNECT_TIMEOUT_MS)
        const session = await dependencies.createSession(workspaceId, { language })
        if (generation !== startGenerationRef.current) {
          void dependencies.abortSession(workspaceId, session.voiceSessionId).catch(() => {})
          return
        }
        sessionIdRef.current = session.voiceSessionId
        setMaxDurationMs(session.maxDurationMs)

        const socket = dependencies.createSocket(voiceUrl, {
          path: "/socket.io/",
          withCredentials: true,
          autoConnect: true,
        })
        socketRef.current = socket

        socket.on("voice:transcript:delta", (delta: VoiceTranscriptDelta) => {
          if (delta.voiceSessionId !== sessionIdRef.current) return
          if (protocolVersionRef.current >= 4 && "protocolVersion" in delta && delta.protocolVersion === 4) {
            if (!delta.isFinal) {
              updateInterim(delta.text)
              return
            }
            const alias = chunkAliasesRef.current.get(delta.chunkId)
            if (alias && delta.revision <= alias.throughRevision) return
            const chunkId = resolveChunkAlias(delta.chunkId)
            const observedRevision = latestRawRevisionByChunkRef.current.get(chunkId)
            if (observedRevision !== undefined && delta.revision <= observedRevision) return
            const afterChunkId = delta.afterChunkId ? resolveChunkAlias(delta.afterChunkId) : undefined
            const inserted =
              onPolishedChunkInsertedRef.current?.({
                chunkId,
                afterChunkId,
                joinPrevious: delta.joinPrevious,
                contentJson: delta.contentJson,
              }) ?? false
            if (!inserted) {
              onCommittedTextRef.current(delta.text, { joinPrevious: delta.joinPrevious })
              latestRawRevisionByChunkRef.current.set(chunkId, delta.revision)
              unavailableV4ChunksRef.current.add(delta.chunkId)
              unavailableV4ChunksRef.current.add(chunkId)
              updateInterim("")
              return
            }
            latestRawRevisionByChunkRef.current.set(chunkId, delta.revision)
            if (alias) {
              setChunks((prev) => {
                const record = prev.get(chunkId)
                if (!record) return prev
                const rawContentJson = appendCanonicalContent(
                  record.rawContentJson ?? parseMarkdown(record.raw),
                  delta.contentJson,
                  !!delta.joinPrevious
                )
                const polishedContentJson = appendCanonicalContent(
                  record.polishedContentJson ?? parseMarkdown(record.polished),
                  delta.contentJson,
                  !!delta.joinPrevious
                )
                const next = new Map(prev)
                next.set(chunkId, {
                  ...record,
                  raw: appendTranscriptText(record.raw, delta.text, !!delta.joinPrevious),
                  polished: appendTranscriptText(record.polished, delta.text, !!delta.joinPrevious),
                  rawContentJson,
                  polishedContentJson,
                })
                return next
              })
            }
            updateInterim("")
            return
          }
          if (delta.revision < acceptedRevisionRef.current) return
          acceptedRevisionRef.current = delta.revision
          if (!delta.isFinal) {
            updateInterim(delta.text)
            return
          }
          if (delta.chunkId && delta.text) {
            if (!sessionChunkIdRef.current) sessionChunkIdRef.current = delta.chunkId
            const inserted = onPolishedChunkInsertedRef.current?.({
              chunkId: delta.chunkId,
              contentJson: delta.contentJson ?? parseMarkdown(delta.text),
            })
            if (!inserted) onCommittedTextRef.current(delta.text)
          } else if (delta.text) {
            onCommittedTextRef.current(delta.text)
          }
          updateInterim("")
        })
        socket.on(
          "voice:transcript:polished",
          (
            chunk: VoiceTranscriptPolished,
            acknowledge?: (ack: { operationId: string; status: VoiceReplacementAckStatus }) => void
          ) => {
            if ("protocolVersion" in chunk && chunk.protocolVersion === 4) {
              const reply = (status: VoiceReplacementAckStatus) =>
                acknowledge?.({ operationId: chunk.operationId, status })
              const recorded = operationStatusesRef.current.get(chunk.operationId)
              if (recorded) {
                reply(recorded)
                return
              }
              let status: VoiceReplacementAckStatus = "stale"
              if (chunk.voiceSessionId === sessionIdRef.current && protocolVersionRef.current >= 4) {
                const unavailable = chunk.sources.some(
                  (source) =>
                    unavailableV4ChunksRef.current.has(source.chunkId) ||
                    unavailableV4ChunksRef.current.has(resolveChunkAlias(source.chunkId))
                )
                if (unavailable) status = "missing"
                const exact =
                  !unavailable &&
                  chunk.sources.every(
                    (source) =>
                      latestRawRevisionByChunkRef.current.get(resolveChunkAlias(source.chunkId)) ===
                      source.throughRevision
                  )
                if (exact) {
                  const target = showOriginalRef.current ? chunk.rawContentJson : chunk.polishedContentJson
                  status =
                    onChunksReplaceRef.current?.({
                      sources: chunk.sources.map((source) => ({
                        ...source,
                        chunkId: resolveChunkAlias(source.chunkId),
                      })),
                      resultChunkId: chunk.resultChunkId,
                      contentJson: target,
                    }) ?? "missing"
                  if (status === "locked" && onGetChunkContentRef.current) {
                    const getChunkContent = onGetChunkContentRef.current
                    const unavailableSourceIds = chunk.sources
                      .map((source) => resolveChunkAlias(source.chunkId))
                      .filter((sourceId) => !getChunkContent(sourceId))
                    setChunks((prev) => {
                      const next = new Map(prev)
                      for (const sourceId of unavailableSourceIds) {
                        const record = next.get(sourceId)
                        if (record) next.set(sourceId, { ...record, locked: true })
                      }
                      return next
                    })
                  }
                  if (status === "applied") {
                    const nextRecord: DictationChunkRecord = {
                      raw: chunk.raw,
                      rawContentJson: chunk.rawContentJson,
                      polished: chunk.polished,
                      polishedContentJson: chunk.polishedContentJson,
                      currentlyShowing: showOriginalRef.current ? "raw" : "polished",
                      locked: false,
                    }
                    const sourceIds = chunk.sources.map((source) => resolveChunkAlias(source.chunkId))
                    for (const [index, source] of chunk.sources.entries()) {
                      const sourceId = sourceIds[index]
                      chunkAliasesRef.current.set(source.chunkId, {
                        resultChunkId: chunk.resultChunkId,
                        throughRevision: source.throughRevision,
                      })
                      chunkAliasesRef.current.set(sourceId, {
                        resultChunkId: chunk.resultChunkId,
                        throughRevision: source.throughRevision,
                      })
                      latestRawRevisionByChunkRef.current.delete(sourceId)
                    }
                    latestRawRevisionByChunkRef.current.set(chunk.resultChunkId, chunk.throughRevision)
                    setChunks((prev) => {
                      const next = new Map(prev)
                      for (const sourceId of sourceIds) next.delete(sourceId)
                      next.set(chunk.resultChunkId, nextRecord)
                      return next
                    })
                  }
                }
              }
              operationStatusesRef.current.set(chunk.operationId, status)
              reply(status)
              return
            }
            const legacyChunk = chunk as Exclude<VoiceTranscriptPolished, VoiceTranscriptReplacementV4>
            if (
              legacyChunk.voiceSessionId !== sessionIdRef.current ||
              legacyChunk.revision < acceptedRevisionRef.current
            )
              return
            acceptedRevisionRef.current = legacyChunk.revision
            if (legacyChunk.chunkId !== sessionChunkIdRef.current) return
            const rawContentJson = legacyChunk.rawContentJson ?? parseMarkdown(legacyChunk.raw)
            const polishedContentJson = legacyChunk.polishedContentJson ?? parseMarkdown(legacyChunk.polished)
            const target = showOriginalRef.current ? rawContentJson : polishedContentJson
            const current = onGetChunkContentRef.current?.(legacyChunk.chunkId) ?? null
            let accepted = current !== null
            if (accepted && JSON.stringify(target) !== JSON.stringify(current)) {
              accepted = onChunkSwapRef.current?.({ chunkId: legacyChunk.chunkId, contentJson: target }) ?? false
            }
            setChunks((prev) => {
              const next = new Map(prev)
              if (!accepted) {
                const existing = prev.get(legacyChunk.chunkId)
                if (existing) next.set(legacyChunk.chunkId, { ...existing, locked: true })
                return next
              }
              next.set(legacyChunk.chunkId, {
                raw: legacyChunk.raw,
                rawContentJson,
                polished: legacyChunk.polished,
                polishedContentJson,
                currentlyShowing: showOriginalRef.current ? "raw" : "polished",
                locked: false,
              })
              return next
            })
            if (!accepted) sessionChunkIdRef.current = null
          }
        )
        socket.on("voice:transcription:error", (e: { code?: string }) => {
          if (socketRef.current === socket) fail(friendlyTranscriptionError(e?.code))
        })
        socket.on("voice:stopped", (payload: VoiceStoppedPayload) => {
          if (socketRef.current !== socket) return
          flushInterim()
          if (protocolVersionRef.current < 4 && payload.outcome !== "success" && payload.outcome !== "empty_input")
            lockAllChunks()
          teardown()
          setState("idle")
          scheduleChunkLock()
        })
        socket.on("disconnect", () => {
          if (socketRef.current !== socket) return
          if (workletRef.current || unsentFramesRef.current) fail("Dictation connection lost")
        })

        const draftContext = onGetDraftContextRef.current?.() ?? null
        const draftBefore = draftContext?.before.trim() || undefined
        const draftAfter = draftContext?.after.trim() || undefined

        socket.emit(
          "voice:start",
          {
            workspaceId,
            voiceSessionId: session.voiceSessionId,
            draftBefore,
            draftAfter,
            maxProtocolVersion: VOICE_PROTOCOL_VERSION,
          },
          (result: VoiceStartAck) => {
            if (generation !== startGenerationRef.current) {
              socket.disconnect()
              return
            }
            protocolVersionRef.current = result.protocolVersion ?? 1
            if (!result?.ok) {
              fail(
                result?.spendDenial
                  ? SPEND_DENIAL_COPY[result.spendDenial]
                  : result?.error || "Couldn't start dictation"
              )
              return
            }
            const backlog = unsentFramesRef.current ?? []
            unsentFramesRef.current = null
            backlogMsRef.current = backlog.length * FRAME_MS
            for (const frame of backlog) socket.emit("voice:audio", frame)
            if (stopWhenConnectedRef.current) requestFormatStop(socket)
          }
        )
      } catch (err) {
        if (generation !== startGenerationRef.current) return
        const message =
          err instanceof DOMException && (err.name === "NotAllowedError" || err.name === "SecurityError")
            ? "Microphone access was denied"
            : "Couldn't start dictation"
        fail(message)
      }
    })()
  }, [
    state,
    workspaceId,
    language,
    fail,
    flushInterim,
    teardown,
    runMeter,
    coordinator,
    coordinatedStop,
    lockAllChunks,
    requestFormatStop,
    dependencies,
  ])

  const stop = useCallback(() => {
    if (state === "connecting") {
      teardown()
      setState("idle")
      return
    }
    if (state !== "recording") return
    coordinator.deactivate(coordinatedStop)
    setState("stopping")
    teardownAudio()
    if (unsentFramesRef.current) stopWhenConnectedRef.current = true
    else if (socketRef.current) requestFormatStop(socketRef.current)
  }, [state, teardownAudio, teardown, requestFormatStop, coordinator, coordinatedStop])
  stopRef.current = stop

  const setShowOriginal = useCallback(
    (target: boolean) => {
      if (target === showOriginal) return
      if (chunks.size === 0) {
        setShowOriginalState(target)
        return
      }
      const next = new Map(chunks)
      for (const [chunkId, record] of chunks) {
        if (record.locked) continue
        const contentJson =
          (target ? record.rawContentJson : record.polishedContentJson) ??
          parseMarkdown(target ? record.raw : record.polished)
        const current = onGetChunkContentRef.current?.(chunkId)
        if (current && JSON.stringify(contentJson) === JSON.stringify(current)) {
          next.set(chunkId, { ...record, currentlyShowing: target ? "raw" : "polished" })
          continue
        }
        const accepted = onChunkSwapRef.current?.({ chunkId, contentJson }) ?? false
        if (accepted) {
          next.set(chunkId, { ...record, currentlyShowing: target ? "raw" : "polished" })
        } else {
          next.set(chunkId, { ...record, locked: true })
          if (chunkId === sessionChunkIdRef.current) sessionChunkIdRef.current = null
        }
      }
      setChunks(next)
      setShowOriginalState(target)
    },
    [chunks, showOriginal]
  )

  const dismissNoAudioWarning = useCallback(() => {
    noAudioDismissedRef.current = true
    warningShownRef.current = false
    setNoAudioWarning(null)
  }, [])

  const dismissError = useCallback(() => {
    setError(null)
    setState("idle")
  }, [])

  const reportUnsentSpeech = useCallback(() => {
    if (!unsentFramesRef.current?.length) return
    toast.error("Dictation was still connecting, so what you said wasn't added", { position: "top-center" })
  }, [])

  const prepareSendAsIs = useCallback(() => {
    let recoveredInterim = false
    if (state === "recording" || state === "connecting" || state === "stopping") {
      recoveredInterim = flushInterim()
      startGenerationRef.current++
      teardownAudio()
      reportUnsentSpeech()
      unsentFramesRef.current = null
      const socket = socketRef.current
      socketRef.current = null
      sessionIdRef.current = null
      resetV4State()
      if (socket) {
        if (protocolVersionRef.current >= 2) {
          socket.timeout(STOP_ACK_TIMEOUT_MS).emit("voice:stop", { mode: "send_as_is" }, () => socket.disconnect())
        } else {
          socket.disconnect()
        }
      }
      coordinator.deactivate(coordinatedStop)
      setState("idle")
    }
    if (
      recoveredInterim ||
      chunksRef.current.size > 0 ||
      sessionChunkIdRef.current !== null ||
      lockTimerRef.current !== null
    )
      lockAllChunks()
  }, [
    state,
    flushInterim,
    teardownAudio,
    coordinator,
    coordinatedStop,
    lockAllChunks,
    resetV4State,
    reportUnsentSpeech,
  ])

  const abort = useCallback(() => {
    startGenerationRef.current++
    updateInterim("")
    teardownAudio()
    unsentFramesRef.current = null
    const socket = socketRef.current
    const sessionId = sessionIdRef.current
    socketRef.current = null
    sessionIdRef.current = null
    resetV4State()
    if (socket) {
      if (protocolVersionRef.current >= 2) socket.emit("voice:stop", { mode: "abort" })
      socket.disconnect()
    } else if (sessionId) {
      void dependencies.abortSession(workspaceId, sessionId).catch(() => {})
    }
    coordinator.deactivate(coordinatedStop)
    lockAllChunks()
    setState("idle")
  }, [
    teardownAudio,
    updateInterim,
    workspaceId,
    coordinator,
    coordinatedStop,
    dependencies,
    lockAllChunks,
    resetV4State,
  ])

  useEffect(() => {
    const onVisibilityChange = () => {
      if (document.visibilityState !== "hidden") return
      const takeAwaitsConnection = state !== "connecting" && unsentFramesRef.current !== null
      if (takeAwaitsConnection) stop()
      else prepareSendAsIs()
    }
    document.addEventListener("visibilitychange", onVisibilityChange)
    return () => document.removeEventListener("visibilitychange", onVisibilityChange)
  }, [state, stop, prepareSendAsIs])

  useEffect(() => {
    return () => {
      const sessionId = sessionIdRef.current
      const hadSocket = socketRef.current !== null
      if (flushInterim()) lockAllChunks()
      reportUnsentSpeech()
      teardown()
      if (lockTimerRef.current !== null) {
        clearTimeout(lockTimerRef.current)
        lockTimerRef.current = null
      }
      if (sessionId && !hadSocket) {
        void dependencies.abortSession(workspaceId, sessionId).catch(() => {})
      }
    }
  }, [flushInterim, lockAllChunks, teardown, workspaceId, dependencies, reportUnsentSpeech])

  let hasUnlockedChunks = false
  for (const record of chunks.values()) {
    if (!record.locked) {
      hasUnlockedChunks = true
      break
    }
  }

  return {
    state,
    supported: supportRef.current.supported,
    unsupportedReason: supportRef.current.reason,
    error,
    interimText,
    level,
    elapsedMs,
    maxDurationMs,
    chunks,
    hasUnlockedChunks,
    showOriginal,
    setShowOriginal,
    noAudioWarning,
    dismissNoAudioWarning,
    dismissError,
    start,
    stop,
    prepareSendAsIs,
    abort,
  }
}
