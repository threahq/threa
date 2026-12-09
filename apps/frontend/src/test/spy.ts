import { vi } from "vitest"

interface ExportSpy<V> {
  mockReturnValue(value: V): ExportSpy<V>
  mockImplementation(factory: () => V): ExportSpy<V>
  mockRestore(): void
}

export function spyOnExport<T extends object, K extends keyof T>(ns: T, key: K): ExportSpy<T[K]> {
  const untypedSpyOn = vi.spyOn as unknown as (obj: unknown, key: string, accessor: "get") => ExportSpy<T[K]>
  return untypedSpyOn(ns, key as string, "get")
}
