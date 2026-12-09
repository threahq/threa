import pino from "pino"
import pretty from "pino-pretty"

const isProduction = process.env.NODE_ENV === "production"
const testLogFile = process.env.THREA_TEST_LOG_FILE
const prettyOptions = {
  colorize: true,
  translateTime: "HH:MM:ss",
  ignore: "pid,hostname",
}

const baseOptions = {
  level: process.env.LOG_LEVEL || "info",
  serializers: {
    error: pino.stdSerializers.err,
  },
}

export const logger = (() => {
  if (!testLogFile) {
    return isProduction ? pino(baseOptions) : pino(baseOptions, pretty(prettyOptions))
  }

  const primaryStream = isProduction ? process.stdout : pretty(prettyOptions)
  const fileStream = pino.destination({
    dest: testLogFile,
    mkdir: true,
    sync: false,
  })

  return pino(baseOptions, pino.multistream([{ stream: primaryStream }, { stream: fileStream }]))
})()
