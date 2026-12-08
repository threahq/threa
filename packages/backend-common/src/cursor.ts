import { HttpError } from "./errors"

interface CursorPayload {
  v: 1
  s: string
  id: string
}

/** An opaque keyset position: the row's sort time and its id as the tie-breaker. */
export function encodeCursor(sortKey: Date, id: string): string {
  const payload: CursorPayload = { v: 1, s: sortKey.toISOString(), id }
  return Buffer.from(JSON.stringify(payload)).toString("base64url")
}

export function decodeCursor(cursor: string): { sortKey: Date; id: string } {
  try {
    const parsed = JSON.parse(Buffer.from(cursor, "base64url").toString("utf-8")) as CursorPayload
    const sortKey = new Date(parsed.s)
    if (
      parsed.v === 1 &&
      typeof parsed.s === "string" &&
      typeof parsed.id === "string" &&
      !Number.isNaN(sortKey.getTime())
    ) {
      return { sortKey, id: parsed.id }
    }
  } catch {
    // Not base64url JSON: the same answer as a well-formed cursor of the wrong shape.
  }
  throw new HttpError("Invalid cursor", { status: 400, code: "INVALID_CURSOR" })
}
