import { describe, it, expect, afterEach, vi } from "vitest"
import { toast } from "sonner"
import { droppedFilesWithHandles, fileHandleFor, openFilesFor, pickFilesWithHandles } from "./file-handles"

function handleFor(file: File): FileSystemFileHandle {
  return { kind: "file", name: file.name, getFile: async () => file } as unknown as FileSystemFileHandle
}

function stubPicker(impl: () => Promise<FileSystemFileHandle[]>) {
  const picker = vi.fn(impl)
  Object.defineProperty(window, "showOpenFilePicker", { value: picker, configurable: true })
  return picker
}

describe("pickFilesWithHandles", () => {
  afterEach(() => {
    delete (window as { showOpenFilePicker?: unknown }).showOpenFilePicker
    vi.restoreAllMocks()
  })

  it("should return the picked files and remember each one's handle", async () => {
    const files = [new File(["a"], "a.txt"), new File(["b"], "b.txt")]
    const handles = files.map(handleFor)
    const picker = stubPicker(async () => handles)

    const picked = await pickFilesWithHandles({ multiple: true })
    expect({
      picked,
      handles: await Promise.all(picked!.map(fileHandleFor)),
      options: picker.mock.calls[0],
    }).toEqual({ picked: files, handles, options: [{ multiple: true }] })
  })

  it("should keep the readable files and report the one that cannot be read", async () => {
    const readable = new File(["a"], "a.txt")
    const gone = {
      kind: "file",
      name: "gone.txt",
      getFile: async () => {
        throw new DOMException("gone", "NotFoundError")
      },
    } as unknown as FileSystemFileHandle
    stubPicker(async () => [handleFor(readable), gone])
    const reported = vi.spyOn(toast, "error").mockImplementation(() => "")

    const picked = await pickFilesWithHandles({ multiple: true })
    expect({ picked, reported: reported.mock.calls }).toEqual({
      picked: [readable],
      reported: [["Failed to read gone.txt"]],
    })
  })

  it("should return no files when the user cancels", async () => {
    stubPicker(async () => {
      throw new DOMException("cancelled", "AbortError")
    })
    expect(await pickFilesWithHandles({ multiple: false })).toEqual([])
  })
})

describe("droppedFilesWithHandles", () => {
  it("should return the dropped files with handles remembered by drop position, and null for a directory or a failed lookup", async () => {
    const files = [new File(["a"], "a.txt"), new File(["b"], "b.txt"), new File(["c"], "c.txt")]
    const fileHandle = handleFor(files[0])
    const results: Array<() => Promise<FileSystemHandle | null>> = [
      async () => fileHandle,
      async () => ({ kind: "directory" }) as FileSystemHandle,
      async () => {
        throw new DOMException("nope", "NotAllowedError")
      },
    ]
    const dataTransfer = {
      files,
      items: results.map((getAsFileSystemHandle) => ({ kind: "file", getAsFileSystemHandle })),
    } as unknown as DataTransfer

    const dropped = droppedFilesWithHandles(dataTransfer)
    expect({ dropped, handles: await Promise.all(dropped.map(fileHandleFor)) }).toEqual({
      dropped: files,
      handles: [fileHandle, null, null],
    })
  })
})

describe("openFilesFor", () => {
  afterEach(() => {
    delete (window as { showOpenFilePicker?: unknown }).showOpenFilePicker
    vi.restoreAllMocks()
  })

  function opened(preferInput: boolean) {
    const picker = stubPicker(async () => [])
    const input = document.createElement("input")
    input.type = "file"
    const click = vi.spyOn(input, "click").mockImplementation(() => {})
    openFilesFor(input, { onChange: () => {}, preferInput })
    return { input: click.mock.calls.length > 0, picker: picker.mock.calls.length > 0 }
  }

  it("should open the input instead of the picker when a touch device prefers it", () => {
    expect({ touch: opened(true), desktop: opened(false) }).toEqual({
      touch: { input: true, picker: false },
      desktop: { input: false, picker: true },
    })
  })
})
