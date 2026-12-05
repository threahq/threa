/**
 * Bun's HTTP clients (`node:http` and `fetch`) pull a response body into memory as fast as the origin
 * sends it, however slowly it is consumed: 1 GiB left unread is 1 GiB held. Reading one window at a
 * time caps what a slow consumer makes this process hold at a single window.
 */
export const READ_WINDOW_BYTES = 8 * 1024 * 1024

/** Yields bytes `start` through `end` (inclusive), asking `readWindow` for one window at a time. */
export async function* readInWindows(
  start: number,
  end: number,
  readWindow: (start: number, end: number) => Promise<AsyncIterable<Uint8Array>>
): AsyncGenerator<Uint8Array> {
  for (let offset = start; offset <= end; offset += READ_WINDOW_BYTES) {
    yield* await readWindow(offset, Math.min(offset + READ_WINDOW_BYTES - 1, end))
  }
}

/**
 * One `bytes=` range resolved against the object's size. `undefined` means the whole object, which is
 * also what S3 serves for a header it does not understand. Throws for a range that starts past the end,
 * where S3 answers 416.
 */
export function resolveByteRange(header: string, sizeBytes: number): { start: number; end: number } | undefined {
  const match = /^bytes=(\d*)-(\d*)$/.exec(header.trim())
  if (!match || (match[1] === "" && match[2] === "")) return undefined
  const last = sizeBytes - 1
  let range: { start: number; end: number }
  if (match[1] === "") {
    range = { start: Math.max(0, sizeBytes - Number(match[2])), end: last }
  } else {
    const start = Number(match[1])
    if (match[2] !== "" && Number(match[2]) < start) return undefined
    range = { start, end: match[2] === "" ? last : Math.min(Number(match[2]), last) }
  }
  if (range.start > range.end) {
    throw new Error(`Range "${header}" is not satisfiable for an object of ${sizeBytes} bytes`)
  }
  return range
}
