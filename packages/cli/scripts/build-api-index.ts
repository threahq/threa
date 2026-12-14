import { readFileSync, writeFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { API_INDEX_FILE, buildApiIndex } from "../src/api-spec"

const pkgDir = resolve(import.meta.dir, "..")
const spec = JSON.parse(readFileSync(resolve(pkgDir, "../../docs/public-api/openapi.json"), "utf8"))
const index = buildApiIndex(spec)
const out = join(pkgDir, "dist", API_INDEX_FILE)
writeFileSync(out, JSON.stringify(index))
console.log(`wrote ${index.operations.length} operations (API ${index.version}) → dist/${API_INDEX_FILE}`)
