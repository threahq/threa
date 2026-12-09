import type { Response } from "express"

export interface AuditSubjectRef {
  type: string
  id?: string
  fromSeq?: number
  toSeq?: number
  fromSync?: string
  toSync?: string
  count?: number
}

export const SUBJECTS_CAP = 100
const REF_ID_SHAPE = /^[A-Za-z0-9:._-]{1,256}$/
const REF_TYPE_SHAPE = /^[a-z_]{1,64}$/

export function capSubjects(refs: AuditSubjectRef[]): AuditSubjectRef[] {
  const clamped = refs.map((ref) => {
    const typeOk = REF_TYPE_SHAPE.test(ref.type)
    const idOk = ref.id === undefined || REF_ID_SHAPE.test(ref.id)
    if (typeOk && idOk) return ref
    return { ...ref, type: typeOk ? ref.type : "invalid", id: ref.id === undefined || idOk ? ref.id : "#redacted" }
  })
  if (clamped.length <= SUBJECTS_CAP) return clamped
  const keptCount = SUBJECTS_CAP - 1
  const kept = clamped.slice(0, keptCount)
  kept.push({ type: "overflow", count: clamped.length - keptCount })
  return kept
}

export interface AuditDenial {
  status: 403 | 404
  subject: AuditSubjectRef
}

const AUDIT_SUBJECTS_KEY = "auditSubjects"
const AUDIT_DENIALS_KEY = "auditDenials"

export function setAuditSubjects(res: Response, refs: AuditSubjectRef[], denials: AuditDenial[] = []): void {
  res.locals[AUDIT_SUBJECTS_KEY] = refs
  res.locals[AUDIT_DENIALS_KEY] = denials
}

export function readAuditSubjects(res: Response): AuditSubjectRef[] | undefined {
  return res.locals[AUDIT_SUBJECTS_KEY] as AuditSubjectRef[] | undefined
}

export function readAuditDenials(res: Response): AuditDenial[] {
  return (res.locals[AUDIT_DENIALS_KEY] as AuditDenial[] | undefined) ?? []
}
