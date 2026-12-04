import type { ChangeEvent } from "react"
import { toast } from "sonner"

interface FilePickerWindow {
  showOpenFilePicker?: (options: { multiple?: boolean }) => Promise<FileSystemFileHandle[]>
}

interface HandleDataTransferItem {
  getAsFileSystemHandle?: () => Promise<FileSystemHandle | null>
}

interface PermissionedHandle {
  queryPermission?: (descriptor: { mode: "read" }) => Promise<PermissionState>
  requestPermission?: (descriptor: { mode: "read" }) => Promise<PermissionState>
}

const handles = new WeakMap<File, Promise<FileSystemFileHandle | null>>()

function asFileHandle(handle: FileSystemHandle | null | undefined): FileSystemFileHandle | null {
  return handle?.kind === "file" ? (handle as FileSystemFileHandle) : null
}

export function rememberFileHandle(
  file: File,
  handle: FileSystemFileHandle | null | Promise<FileSystemHandle | null>
): void {
  handles.set(
    file,
    Promise.resolve(handle).then(asFileHandle, () => null)
  )
}

export function fileHandleFor(file: File): Promise<FileSystemFileHandle | null> {
  return handles.get(file) ?? Promise.resolve(null)
}

function pickerOf(): FilePickerWindow["showOpenFilePicker"] {
  return typeof window === "undefined" ? undefined : (window as FilePickerWindow).showOpenFilePicker
}

/**
 * Opens the File System Access picker so each picked file keeps a handle a reload can reopen.
 * `null`: the API is missing or refused to open — use the file input instead. Cancel → `[]`.
 * A picked file that cannot be read is reported and left out.
 */
export async function pickFilesWithHandles(options: { multiple: boolean }): Promise<File[] | null> {
  const showOpenFilePicker = pickerOf()
  if (!showOpenFilePicker) return null
  let picked: FileSystemFileHandle[]
  try {
    picked = await showOpenFilePicker({ multiple: options.multiple })
  } catch (err) {
    if (err instanceof DOMException && err.name === "AbortError") return []
    return null
  }
  const files = await Promise.all(
    picked.map(async (handle) => {
      try {
        const file = await handle.getFile()
        rememberFileHandle(file, handle)
        return file
      } catch {
        toast.error(`Failed to read ${handle.name}`)
        return null
      }
    })
  )
  return files.filter((file) => file !== null)
}

function filesChangeEvent(files: File[]): ChangeEvent<HTMLInputElement> {
  return {
    target: { files, value: "" },
    currentTarget: { files, value: "" },
  } as unknown as ChangeEvent<HTMLInputElement>
}

/**
 * Opens files for a hidden file input: the handle-keeping picker where it exists, the input itself
 * otherwise. Picked files reach the input's own change handler. `preferInput` keeps the input on
 * mobile, where its native chooser also offers camera and gallery.
 */
export function openFilesFor(
  input: HTMLInputElement | null,
  options: {
    onChange: (event: ChangeEvent<HTMLInputElement>) => void
    onCancel?: () => void
    preferInput?: boolean
  }
): void {
  if (!input || input.disabled) return
  if (options.preferInput || input.accept || input.hasAttribute("capture") || !pickerOf()) {
    input.click()
    return
  }
  void pickFilesWithHandles({ multiple: input.multiple })
    .then((files) => {
      if (files === null) input.click()
      else if (files.length === 0) options.onCancel?.()
      else options.onChange(filesChangeEvent(files))
    })
    .catch(() => options.onCancel?.())
}

/**
 * The dropped files, each with its handle remembered. Call synchronously in the drop handler (the
 * DataTransfer is emptied once it returns) and upload these exact objects: handles are keyed by
 * `File` identity, which a second read of `dataTransfer.files` is not promised to keep.
 */
export function droppedFilesWithHandles(dataTransfer: DataTransfer | null | undefined): File[] {
  if (!dataTransfer) return []
  const files = Array.from(dataTransfer.files)
  const items = Array.from(dataTransfer.items ?? []).filter((item) => item.kind === "file")
  if (items.length !== files.length) return files
  items.forEach((item, index) => {
    const getHandle = (item as DataTransferItem & HandleDataTransferItem).getAsFileSystemHandle
    if (!getHandle) return
    let pending: Promise<FileSystemHandle | null>
    try {
      pending = getHandle.call(item)
    } catch {
      return
    }
    rememberFileHandle(files[index], pending)
  })
  return files
}

/** Read permission on a remembered handle; `request` must run inside a user gesture. */
export async function fileHandlePermission(handle: FileSystemFileHandle, request: boolean): Promise<PermissionState> {
  const permissioned = handle as FileSystemFileHandle & PermissionedHandle
  const ask = request ? permissioned.requestPermission : permissioned.queryPermission
  if (!ask) return "denied"
  try {
    return await ask.call(handle, { mode: "read" })
  } catch {
    return "denied"
  }
}
