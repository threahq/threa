#!/usr/bin/env bun
import { mkdir, readdir, copyFile, stat, utimes, rm } from "node:fs/promises"
import { existsSync } from "node:fs"
import path from "node:path"

export interface RetainAssetsOptions {
  distAssetsDir: string
  retainDir: string
  now?: number
  retentionMs?: number
  maxRetained?: number
}

export interface RetainAssetsResult {
  revived: number
  retained: number
  pruned: number
}

const DEFAULT_RETENTION_MS = 14 * 24 * 60 * 60 * 1000

const DEFAULT_MAX_RETAINED = 10000

function isDeployable(name: string): boolean {
  return !name.endsWith(".map")
}

export async function retainAssets(options: RetainAssetsOptions): Promise<RetainAssetsResult> {
  const now = options.now ?? Date.now()
  const retentionMs = options.retentionMs ?? DEFAULT_RETENTION_MS
  const maxRetained = options.maxRetained ?? DEFAULT_MAX_RETAINED
  const { distAssetsDir, retainDir } = options

  if (!existsSync(distAssetsDir)) {
    throw new Error(`dist assets dir not found: ${distAssetsDir} (did 'vite build' run first?)`)
  }
  await mkdir(retainDir, { recursive: true })

  const currentNames = new Set<string>()
  for (const name of await readdir(distAssetsDir)) {
    if (!isDeployable(name)) continue
    const src = path.join(distAssetsDir, name)
    const info = await stat(src)
    if (!info.isFile()) continue
    currentNames.add(name)
    const dest = path.join(retainDir, name)
    await copyFile(src, dest)
    await utimes(dest, new Date(now), new Date(now))
  }

  let pruned = 0
  const survivors: { name: string; mtimeMs: number }[] = []
  for (const name of await readdir(retainDir)) {
    const filePath = path.join(retainDir, name)
    const info = await stat(filePath)
    if (!info.isFile()) continue
    if (!isDeployable(name)) {
      await rm(filePath)
      pruned++
      continue
    }
    if (!currentNames.has(name) && now - info.mtimeMs > retentionMs) {
      await rm(filePath)
      pruned++
      continue
    }
    survivors.push({ name, mtimeMs: info.mtimeMs })
  }

  survivors.sort((a, b) => b.mtimeMs - a.mtimeMs)
  const evictable = survivors.filter((entry) => !currentNames.has(entry.name))
  for (const entry of evictable.slice(Math.max(0, maxRetained - currentNames.size))) {
    await rm(path.join(retainDir, entry.name))
    pruned++
  }

  let revived = 0
  for (const name of await readdir(retainDir)) {
    if (currentNames.has(name)) continue
    const src = path.join(retainDir, name)
    const info = await stat(src)
    if (!info.isFile()) continue
    await copyFile(src, path.join(distAssetsDir, name))
    revived++
  }

  const retained = (await readdir(retainDir)).length
  return { revived, retained, pruned }
}

if (import.meta.main) {
  const distAssetsDir = path.resolve(import.meta.dir, "../dist/assets")
  const retainDir = path.resolve(import.meta.dir, "../.retained-assets")
  const result = await retainAssets({ distAssetsDir, retainDir })
  console.log(
    `[retain-assets] revived ${result.revived} old chunk(s), pruned ${result.pruned}, ${result.retained} retained`
  )
}
