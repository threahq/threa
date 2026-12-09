type DirectoryMethod = (this: unknown, name: string, options?: never) => Promise<unknown>

interface ProbeDirectory {
  getFileHandle: DirectoryMethod
  removeEntry: DirectoryMethod
}

const PROBE_PREFIX = ".opfs-sahpool-sync-check-"

export async function reuseVersionProbe<T>(
  directory: ProbeDirectory,
  poolName: string,
  install: () => Promise<T>
): Promise<T> {
  const { getFileHandle, removeEntry } = directory
  const reused = `${PROBE_PREFIX}${poolName}`
  directory.getFileHandle = function (this: unknown, name, options) {
    return getFileHandle.call(this, name.startsWith(PROBE_PREFIX) ? reused : name, options)
  }
  directory.removeEntry = function (this: unknown, name, options) {
    return name.startsWith(PROBE_PREFIX) ? Promise.resolve() : removeEntry.call(this, name, options)
  }
  try {
    return await install()
  } finally {
    directory.getFileHandle = getFileHandle
    directory.removeEntry = removeEntry
  }
}
