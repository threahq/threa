const SQLITE_MARKS_PREFIX = "sqliteMarks:"

export function sqliteMarksStore(store: string): string {
  return SQLITE_MARKS_PREFIX + store
}

export function isSqliteMarksStore(name: string): boolean {
  return name.startsWith(SQLITE_MARKS_PREFIX)
}

export function sqliteMarksSchema(stores: readonly string[]): Record<string, string> {
  return Object.fromEntries(stores.map((store) => [sqliteMarksStore(store), "writer"]))
}

export const SQLITE_INCARNATION_STORE = "sqliteIncarnation"

export function mirrorChannelName(idbName: string): string {
  return `threa-sqlite-mirror:${idbName}`
}
