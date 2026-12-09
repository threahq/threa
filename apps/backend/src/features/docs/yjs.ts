import * as Y from "yjs"
import {
  prosemirrorJSONToYDoc,
  updateYFragment,
  yDocToProsemirrorJSON,
  yXmlFragmentToProseMirrorRootNode,
} from "y-prosemirror"
import { ensureBlockIds } from "@threahq/prosemirror"
import { getThreaSchema, normalizeContentJson } from "@threahq/prosemirror/schema"
import { DOC_FRAGMENT, type JSONContent } from "@threahq/types"
import { blockId } from "../../lib/id"

export const DOC_SERVER_CLIENT_ID = 1

export class DocUpdateNotApplicableError extends Error {
  constructor() {
    super("Yjs update depends on state the doc does not have")
    this.name = "DocUpdateNotApplicableError"
  }
}

export class DocUpdateInvalidError extends Error {
  constructor(options?: { cause?: unknown }) {
    super("Not a valid Yjs update for a Threa doc", options)
    this.name = "DocUpdateInvalidError"
  }
}

function emptyDocJson(): JSONContent {
  return { type: "doc", content: [] }
}

function captureUpdates<T>(ydoc: Y.Doc, fn: () => T): { result: T; update: Uint8Array | null } {
  const writes: Uint8Array[] = []
  const onUpdate = (written: Uint8Array) => {
    writes.push(written)
  }
  ydoc.on("update", onUpdate)
  try {
    const result = fn()
    return { result, update: writes.length > 0 ? Y.mergeUpdates(writes) : null }
  } finally {
    ydoc.off("update", onUpdate)
  }
}

export function loadDocState({
  snapshot,
  updates,
}: {
  snapshot: Uint8Array | null
  updates: readonly Uint8Array[]
}): Y.Doc {
  const ydoc = new Y.Doc()
  ydoc.transact(() => {
    if (snapshot) Y.applyUpdate(ydoc, snapshot)
    for (const update of updates) Y.applyUpdate(ydoc, update)
  })
  return ydoc
}

export function applyClientUpdate(ydoc: Y.Doc, update: Uint8Array): void {
  try {
    if (Y.decodeUpdate(update).structs.some((struct) => struct.id.client === DOC_SERVER_CLIENT_ID)) {
      throw new Error(`Client ${DOC_SERVER_CLIENT_ID} is the server`)
    }
    Y.applyUpdate(ydoc, update)
  } catch (error) {
    throw new DocUpdateInvalidError({ cause: error })
  }
  if (ydoc.store.pendingStructs !== null || ydoc.store.pendingDs !== null) throw new DocUpdateNotApplicableError()
}

export function applyClientWrite(
  ydoc: Y.Doc,
  update: Uint8Array,
  previousBody: JSONContent
): { applied: false } | { applied: true; stored: Uint8Array; content: JSONContent; serverUpdate: Uint8Array | null } {
  const before = Y.snapshot(ydoc)
  const heldBefore = Y.encodeStateVector(ydoc)
  applyClientUpdate(ydoc, update)
  if (Y.equalSnapshots(before, Y.snapshot(ydoc))) return { applied: false }
  const stored = Y.diffUpdate(update, heldBefore)
  const { result: content, update: serverUpdate } = captureUpdates(ydoc, () => {
    const repaired = readRepairedContent(ydoc)
    const stamped = ensureBlockIds(repaired, blockId, previousBody)
    if (stamped === repaired) return repaired
    writeContentJson(ydoc, stamped)
    return readRepairedContent(ydoc)
  })
  return { applied: true, stored, content, serverUpdate }
}

export function applyServerContent(
  ydoc: Y.Doc,
  json: JSONContent,
  options: { staging?: JSONContent } = {}
): { update: Uint8Array | null; content: JSONContent } {
  const { result: content, update } = captureUpdates(ydoc, () => {
    try {
      ydoc.transact(() => {
        if (options.staging) writeContentJson(ydoc, options.staging)
        writeContentJson(ydoc, json)
      })
    } catch (error) {
      throw new DocUpdateInvalidError({ cause: error })
    }
    return readRepairedContent(ydoc)
  })
  return { update, content }
}

function readRepairedContent(ydoc: Y.Doc): JSONContent {
  let json: JSONContent
  try {
    json = yXmlFragmentToProseMirrorRootNode(ydoc.getXmlFragment(DOC_FRAGMENT), getThreaSchema()).toJSON()
  } catch (error) {
    throw new DocUpdateInvalidError({ cause: error })
  }
  if (!json.content?.length) return emptyDocJson()
  try {
    return normalizeContentJson(json)
  } catch (error) {
    throw new DocUpdateInvalidError({ cause: error })
  }
}

export function encodeFullState(ydoc: Y.Doc): Uint8Array {
  return Y.encodeStateAsUpdate(ydoc)
}

export function isDecodableStateVector(stateVector: Uint8Array): boolean {
  try {
    Y.decodeStateVector(stateVector)
    return true
  } catch {
    return false
  }
}

export function ydocToContentJson(ydoc: Y.Doc): JSONContent {
  if (ydoc.getXmlFragment(DOC_FRAGMENT).length === 0) return emptyDocJson()
  return normalizeContentJson(yDocToProsemirrorJSON(ydoc, DOC_FRAGMENT) as JSONContent)
}

export function contentJsonToYDoc(json: JSONContent): Y.Doc {
  return prosemirrorJSONToYDoc(getThreaSchema(), json, DOC_FRAGMENT)
}

export function writeContentJson(ydoc: Y.Doc, json: JSONContent): Uint8Array {
  const before = Y.encodeStateVector(ydoc)
  const node = getThreaSchema().nodeFromJSON(json)
  updateYFragment(ydoc, ydoc.getXmlFragment(DOC_FRAGMENT), node, { mapping: new Map(), isOMark: new Map() })
  return Y.encodeStateAsUpdate(ydoc, before)
}

export function encodeUpdateBase64(update: Uint8Array): string {
  return Buffer.from(update).toString("base64")
}

export function decodeUpdateBase64(encoded: string): Uint8Array {
  return new Uint8Array(Buffer.from(encoded, "base64"))
}
