type Env = Record<string, string | undefined>

function readInteger(env: Env, name: string, min: 0 | 1): number | undefined {
  const raw = env[name]?.trim()
  if (raw === undefined || raw === "") return undefined
  const value = Number(raw)
  if (!/^\d+$/.test(raw) || !Number.isSafeInteger(value) || value < min) {
    throw new Error(`${name} must be ${min === 1 ? "a positive" : "a non-negative"} integer, got "${raw}"`)
  }
  return value
}

export function readPositiveInt(env: Env, name: string, fallback: number): number
export function readPositiveInt(env: Env, name: string): number | undefined
export function readPositiveInt(env: Env, name: string, fallback?: number): number | undefined {
  return readInteger(env, name, 1) ?? fallback
}

export function readNonNegativeInt(env: Env, name: string, fallback: number): number {
  return readInteger(env, name, 0) ?? fallback
}
