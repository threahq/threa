import { HttpError } from "./errors"

export interface KeysetCursor {
  at: string
  id: string
}

const TIMESTAMP_TEXT = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(\.\d+)?Z$/

function isRealInstant(at: string): boolean {
  const match = TIMESTAMP_TEXT.exec(at)
  if (!match) return false
  const [year, month, day, hour, minute, second] = match.slice(1, 7).map(Number)
  const utc = new Date(Date.UTC(year!, month! - 1, day!, hour!, minute!, second!))
  return (
    utc.getUTCFullYear() === year &&
    utc.getUTCMonth() === month! - 1 &&
    utc.getUTCDate() === day &&
    utc.getUTCHours() === hour &&
    utc.getUTCMinutes() === minute &&
    utc.getUTCSeconds() === second
  )
}

export const KEYSET_EPOCH = "1970-01-01T00:00:00.000000Z"

export function encodeKeysetCursor(cursor: KeysetCursor): string {
  return Buffer.from(`${cursor.at}|${cursor.id}`, "utf8").toString("base64url")
}

export function decodeKeysetCursor(raw: string | undefined): KeysetCursor | undefined {
  if (raw === undefined) return undefined
  const decoded = Buffer.from(raw, "base64url").toString("utf8")
  const separator = decoded.indexOf("|")
  const at = decoded.slice(0, separator)
  const id = decoded.slice(separator + 1)
  if (separator === -1 || id.length === 0 || !isRealInstant(at)) {
    throw new HttpError("Invalid cursor", { status: 400, code: "INVALID_CURSOR" })
  }
  return { at, id }
}
