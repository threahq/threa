import sqlite3InitModule from "@sqlite.org/sqlite-wasm"
import { afterAll, beforeAll } from "vitest"
import { db, setActiveDb } from "../database"
import { mirroredDatabases } from "./mirrored-databases"
import { isMirroredStore } from "./stores"

beforeAll(async () => {
  const { openMirrored } = mirroredDatabases(await sqlite3InitModule(), [])
  const { database, mirror } = openMirrored()
  await database.open()
  if (!mirror.readWrite) throw new Error("The read-write suite's database is not served by SQLite")
  setActiveDb(database)
})

afterAll(async () => {
  const mirrored = db.tables.filter((table) => isMirroredStore(table.name))
  if (db.isOpen()) await db.transaction("rw", mirrored, () => {})
})
