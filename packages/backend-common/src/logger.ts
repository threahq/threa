import pino from "pino"

const isProduction = process.env.NODE_ENV === "production"
const testLogFile = process.env.THREA_TEST_LOG_FILE
const level = (process.env.LOG_LEVEL || "info") as pino.Level
const prettyTransport = {
  target: "pino-pretty",
  options: { colorize: true, translateTime: "HH:MM:ss", ignore: "pid,hostname,severity" },
}

const GCP_SEVERITY: Record<number, string> = {
  10: "DEBUG",
  20: "DEBUG",
  30: "INFO",
  40: "WARNING",
  50: "ERROR",
  60: "CRITICAL",
}

const destinations: pino.StreamEntry[] = [
  { level, stream: isProduction ? process.stdout : pino.transport(prettyTransport) },
]
if (testLogFile) {
  destinations.push({ level, stream: pino.destination({ dest: testLogFile, mkdir: true, sync: false }) })
}

const streams = pino.multistream(destinations)

export const logger = pino(
  {
    level,
    serializers: { error: pino.stdSerializers.err },
    mixin: (_context, levelValue) => ({ severity: GCP_SEVERITY[levelValue] ?? "DEFAULT" }),
  },
  streams
)

export function addLogDestination(entry: { level: pino.Level; stream: pino.DestinationStream }): void {
  streams.add(entry)
  if (pino.levels.values[entry.level]! < logger.levelVal) {
    logger.level = entry.level
  }
}
