import sqlite3InitModule from "@sqlite.org/sqlite-wasm"
import { beforeAll } from "vitest"
import { setActiveDb } from "../database"
import { mirroredDatabases } from "./mirrored-databases"

beforeAll(async () => {
  const { openMirrored } = mirroredDatabases(await sqlite3InitModule(), [])
  const { database, mirror } = openMirrored()
  await database.open()
  if (!mirror.readWrite) throw new Error("The read-write suite's database is not served by SQLite")
  setActiveDb(database)
})
