import { z } from "zod"
import { calculateBackoffMs, logger } from "@threahq/backend-common"
import type { SlackEventIntake } from "../events/intake"
import type { SlackClient } from "./client"

const RECONNECT_BASE_MS = 1_000
const RECONNECT_MAX_MS = 60_000

/** The frame fields the bridge reads (/apis/events-api/using-socket-mode); each frame is one JSON text message. */
const frameSchema = z.looseObject({
  type: z.string(),
  envelope_id: z.string().min(1).optional(),
  payload: z.unknown().optional(),
  retry_attempt: z.number().optional(),
  reason: z.string().optional(),
})
type Frame = z.infer<typeof frameSchema>

/** How one connection ended: `requested` after Slack's `disconnect` frame, `dropped` after a `hello`, else `failed`. */
type ConnectionEnd = "requested" | "dropped" | "failed"

/**
 * Receives Events API deliveries over Slack's Socket Mode instead of a public request URL. Each connection starts with
 * `apps.connections.open`; each `events_api` envelope goes through the same intake as the webhook and is acknowledged
 * with its `envelope_id` only once the intake stored it, so an envelope that failed to store is redelivered by Slack.
 * A `disconnect` frame reconnects at once; a dropped or failed connection reconnects with backoff.
 */
export class SlackSocketMode {
  private stopped = true
  private socket: WebSocket | null = null
  private loop: Promise<void> | null = null
  private wake: (() => void) | null = null
  private readonly inFlight = new Set<Promise<void>>()

  constructor(private readonly deps: { appToken: string; slack: SlackClient; intake: SlackEventIntake }) {}

  /** Starts connecting in the background; boot does not wait for Slack. */
  start(): void {
    if (!this.stopped) return
    this.stopped = false
    this.loop = this.run()
  }

  /** Closes the connection, then waits for envelopes already being stored. Unacknowledged ones Slack sends again. */
  async stop(): Promise<void> {
    if (this.stopped) return
    this.stopped = true
    this.wake?.()
    this.socket?.close(1000, "bridge stopping")
    await this.loop
    await Promise.allSettled([...this.inFlight])
  }

  private async run(): Promise<void> {
    let failures = 0
    while (!this.stopped) {
      if (failures > 0) {
        const delayMs = calculateBackoffMs({ baseMs: RECONNECT_BASE_MS, retryCount: failures, maxMs: RECONNECT_MAX_MS })
        logger.info({ delayMs, failures }, "Reconnecting to Slack Socket Mode after a delay")
        await this.sleep(delayMs)
        if (this.stopped) return
      }
      let end: ConnectionEnd
      try {
        const url = await this.deps.slack.appsConnectionsOpen(this.deps.appToken)
        if (this.stopped) return
        end = await this.connect(url)
      } catch (error) {
        logger.error({ err: error }, "Opening a Slack Socket Mode connection failed")
        end = "failed"
      }
      if (end === "requested") failures = 0
      else if (end === "dropped") failures = 1
      else failures += 1
    }
  }

  /** One connection, from open to close; the URL carries a connection ticket and is never logged. */
  private connect(url: string): Promise<ConnectionEnd> {
    return new Promise((resolve) => {
      const socket = new WebSocket(url)
      this.socket = socket
      let end: ConnectionEnd = "failed"

      socket.addEventListener("message", (message) => {
        const frame = this.parse(message.data)
        if (!frame) return
        if (frame.type === "hello") {
          end = "dropped"
          logger.info("Connected to Slack Socket Mode")
          return
        }
        if (frame.type === "disconnect") {
          end = "requested"
          logger.info({ reason: frame.reason ?? null }, "Slack asked the Socket Mode connection to reconnect")
          socket.close(1000, "reconnecting")
          return
        }
        if (frame.envelope_id !== undefined) this.track(this.handle(socket, frame, frame.envelope_id))
      })
      socket.addEventListener("error", () => {
        logger.warn("Slack Socket Mode connection error")
      })
      socket.addEventListener("close", (event) => {
        if (this.socket === socket) this.socket = null
        logger.info({ code: event.code, end }, "Slack Socket Mode connection closed")
        resolve(end)
      })
    })
  }

  private parse(data: unknown): Frame | null {
    let json: unknown
    try {
      json = JSON.parse(typeof data === "string" ? data : Buffer.from(data as ArrayBuffer).toString("utf8"))
    } catch {
      logger.warn("Ignored a Slack Socket Mode frame that is not JSON")
      return null
    }
    const frame = frameSchema.safeParse(json)
    if (!frame.success) {
      logger.warn("Ignored a malformed Slack Socket Mode frame")
      return null
    }
    return frame.data
  }

  /** Stores an `events_api` envelope, then acknowledges it. Any other envelope is acknowledged unread. */
  private async handle(socket: WebSocket, frame: Frame, envelopeId: string): Promise<void> {
    if (frame.type === "events_api") {
      try {
        await this.deps.intake.receive(frame.payload, { retryNum: frame.retry_attempt ?? null })
      } catch (error) {
        logger.error({ err: error, envelopeId }, "Storing a Socket Mode event failed; Slack will send it again")
        return
      }
    } else {
      logger.info({ type: frame.type }, "Acknowledged a Socket Mode envelope the bridge does not use")
    }
    if (socket.readyState !== WebSocket.OPEN) return
    socket.send(JSON.stringify({ envelope_id: envelopeId }))
  }

  private track(work: Promise<void>): void {
    this.inFlight.add(work)
    void work.finally(() => this.inFlight.delete(work))
  }

  /** A backoff wait that `stop` cuts short. */
  private sleep(ms: number): Promise<void> {
    return new Promise((resolve) => {
      const done = () => {
        clearTimeout(timer)
        this.wake = null
        resolve()
      }
      const timer = setTimeout(done, ms)
      this.wake = done
    })
  }
}
