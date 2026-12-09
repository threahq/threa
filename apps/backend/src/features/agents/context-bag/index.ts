// Public API for the context-bag feature.
// External consumers import from here (INV-52).
export { ContextBagRepository } from "./repository"

export { assertRefAccess } from "./registry"

export { resolveBagForStream, persistSnapshot } from "./resolve"
export type { ResolvedBag } from "./resolve"

export { createContextBagHandlers } from "./handlers"
export { fetchStreamBag } from "./fetch-stream-bag"
export { appendBagToSystemPrompt } from "./prompt"
export { contextBagSchema } from "./schemas"
