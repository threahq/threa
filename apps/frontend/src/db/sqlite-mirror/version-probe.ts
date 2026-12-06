type DirectoryMethod = (this: unknown, name: string, options?: never) => Promise<unknown>

interface ProbeDirectory {
  getFileHandle: DirectoryMethod
  removeEntry: DirectoryMethod
}

const PROBE_PREFIX = ".opfs-sahpool-sync-check-"

/**
 * The pool's install checks for a synchronous `close()` by creating and
 * deleting a randomly named file at the OPFS root, every time. The file lookup
 * that creates it has stalled installs for seconds on Android Chrome, so while
 * `install` runs the probe reuses one file per pool and leaves it in place;
 * pools stay apart so concurrent installs never contend for its handle.
 */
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
