import type { Pool } from "pg"

export interface BackfillContext {
  pool: Pool
}

export interface BackfillDefinition<Chunk = unknown> {
  name: string
  plan(ctx: BackfillContext, workspaceId: string, params?: unknown): Promise<Chunk[]>
  processChunk(ctx: BackfillContext, workspaceId: string, chunk: Chunk): Promise<{ processed: number }>
}

const registry = new Map<string, BackfillDefinition>()

export function registerBackfill<Chunk>(def: BackfillDefinition<Chunk>): void {
  registry.set(def.name, def as BackfillDefinition)
}

export function getBackfill(name: string): BackfillDefinition | undefined {
  return registry.get(name)
}

export function listBackfillNames(): string[] {
  return [...registry.keys()]
}
