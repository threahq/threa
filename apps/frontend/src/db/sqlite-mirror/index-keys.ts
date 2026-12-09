import { encodeKey } from "./key-codec"

const FAILURE = Symbol("failure")

function evaluatePath(value: unknown, keyPath: string): unknown {
  if (keyPath === "") return value
  let current = value
  for (const identifier of keyPath.split(".")) {
    if (identifier === "length" && (typeof current === "string" || Array.isArray(current))) {
      current = current.length
    } else if (current !== null && typeof current === "object" && Object.hasOwn(current, identifier)) {
      current = (current as Record<string, unknown>)[identifier]
    } else {
      return FAILURE
    }
  }
  return current
}

function tryEncode(value: unknown): Uint8Array | null {
  try {
    return encodeKey(value as IDBValidKey)
  } catch {
    return null
  }
}

export function indexKeys(value: unknown, keyPath: string | string[], multiEntry: boolean): Uint8Array[] {
  const extracted = Array.isArray(keyPath)
    ? keyPath.map((path) => evaluatePath(value, path))
    : evaluatePath(value, keyPath)
  if (extracted === FAILURE || (Array.isArray(keyPath) && (extracted as unknown[]).includes(FAILURE))) return []
  if (!multiEntry || !Array.isArray(extracted)) {
    const key = tryEncode(extracted)
    return key ? [key] : []
  }
  const keys: Uint8Array[] = []
  for (let i = 0; i < extracted.length; i++) {
    const key = Object.hasOwn(extracted, i) ? tryEncode(extracted[i]) : null
    if (key) keys.push(key)
  }
  return keys
}
