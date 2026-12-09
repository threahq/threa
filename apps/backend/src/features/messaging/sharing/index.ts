export { ShareService } from "./service"
export { SharedMessageRepository, SharedDocRepository } from "./repository"
export { invalidatePointersForEvent } from "./outbox-handler"
export {
  hydrateSharedMessageRefs,
  hydrateSharedMessageRefsForRoom,
  hydrateSharedMessageRefsForAccessibleSet,
  collectSharedMessageIds,
  collectSharedMessageRefs,
  toDualSlotMaps,
  type HydratedSharedMessage,
  type DualSlotMaps,
} from "./hydration"
