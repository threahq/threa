import { useSyncExternalStore } from "react"
import { onStorageUpgrade, storageUpgrade, type StorageUpgradeProgress } from "@/db/sqlite-mirror/storage-mode"

export function useStorageUpgrade(): StorageUpgradeProgress | null {
  return useSyncExternalStore(onStorageUpgrade, storageUpgrade)
}
