import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import type { PersonaConfigPatch, PersonaResolvedConfig } from "@threahq/types"
import { useDiscardPersonaDraft, useSavePersonaDraft } from "@/hooks/use-personas"
import {
  applyPatch,
  computeSparsePatch,
  patchesEqual,
  valuesEqual,
  type PersonaFormField,
  type PersonaFormValues,
  type SyncState,
} from "./persona-form"

interface UsePersonaDraftEditorParams {
  workspaceId: string
  personaId: string
  baseline: PersonaResolvedConfig
  savedPatch: PersonaConfigPatch | null
  draftPatch: PersonaConfigPatch | null
  editableFields: readonly PersonaFormField[]
  overrideUpdatedAt: string | null
  onSyncStateChange?: (sync: SyncState) => void
}

export function usePersonaDraftEditor({
  workspaceId,
  personaId,
  baseline,
  savedPatch,
  draftPatch,
  editableFields,
  overrideUpdatedAt,
  onSyncStateChange,
}: UsePersonaDraftEditorParams) {
  const savedValues = useMemo(() => applyPatch(baseline, savedPatch), [baseline, savedPatch])

  const [values, setValues] = useState<PersonaFormValues>(() =>
    draftPatch ? applyPatch(baseline, draftPatch) : savedValues
  )
  const [conflict, setConflict] = useState(false)
  const [sync, setSync] = useState<SyncState>("idle")
  const notifySync = useCallback(
    (next: SyncState) => {
      setSync(next)
      onSyncStateChange?.(next)
    },
    [onSyncStateChange]
  )

  const editedRef = useRef(false)
  const ackRef = useRef<{ updatedAt: string | null; values: PersonaFormValues }>({
    updatedAt: overrideUpdatedAt,
    values: savedValues,
  })

  const sparsePatch = useMemo(
    () => computeSparsePatch(values, baseline, editableFields),
    [values, baseline, editableFields]
  )
  const isDirty = !patchesEqual(sparsePatch, savedPatch ?? {})

  const saveDraft = useSavePersonaDraft(workspaceId, personaId)
  const discardDraft = useDiscardPersonaDraft(workspaceId, personaId)

  const patchRef = useRef(sparsePatch)
  patchRef.current = sparsePatch
  const patchKey = JSON.stringify(sparsePatch)
  useEffect(() => {
    if (!editedRef.current) return
    notifySync("syncing")
    const timer = setTimeout(() => {
      if (!editedRef.current) return
      saveDraft.mutate(patchRef.current, {
        onSuccess: () => notifySync("synced"),
        onError: () => notifySync("error"),
      })
    }, 700)
    return () => clearTimeout(timer)
  }, [patchKey])

  useEffect(() => {
    if (overrideUpdatedAt === ackRef.current.updatedAt) return
    const savedBaselineChanged = !valuesEqual(savedValues, ackRef.current.values, editableFields)
    const holdsUnsyncedWork = !valuesEqual(values, ackRef.current.values, editableFields)
    ackRef.current = { updatedAt: overrideUpdatedAt, values: savedValues }
    if (!savedBaselineChanged) return
    if (holdsUnsyncedWork) {
      setConflict(true)
      return
    }
    setValues(savedValues)
    editedRef.current = false
    setConflict(false)
  }, [overrideUpdatedAt, savedValues, editableFields, values])

  const setField = useCallback(<K extends keyof PersonaFormValues>(field: K, value: PersonaFormValues[K]) => {
    editedRef.current = true
    setValues((prev) => ({ ...prev, [field]: value }))
  }, [])

  const resetField = useCallback(
    <K extends keyof PersonaFormValues>(field: K) => {
      editedRef.current = true
      setValues((prev) => ({ ...prev, [field]: baseline[field] as PersonaFormValues[K] }))
    },
    [baseline]
  )

  const commitAck = useCallback((updatedAt: string | null, committed: PersonaFormValues) => {
    ackRef.current = { updatedAt, values: committed }
    editedRef.current = false
  }, [])

  const resetToSaved = useCallback(() => {
    setValues(savedValues)
    editedRef.current = false
    setConflict(false)
  }, [savedValues])

  return {
    values,
    setValues,
    setField,
    resetField,
    savedValues,
    sparsePatch,
    isDirty,
    sync,
    notifySync,
    conflict,
    setConflict,
    editedRef,
    commitAck,
    resetToSaved,
    saveDraft,
    discardDraft,
  }
}
